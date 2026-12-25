# ov-2170: the conversation jumped to its questions after a tab switch

Native run 51714338837 on d4eeffb2b was red on Android's phone and tablet: "back from the Board, the thread moved".

**In short**

- **The phone's was a real fault, from ov-2169.** iPhone had it too, by the same code. Fixed.
- **In the run's tablet log the conversation hadn't moved by a pixel**: the check compared the questions in view under it, which had changed from a line to a card, as they should beside the Board.
- **In the browser stand-in the tablet's conversation did jump to its questions.** Fixed: docked, it stays at its line as they change and as more arrive.
- **At the very start of the conversation it still jumped, on all three.** Fixed, and with it two causes that showed there: rows drawn away from where their heights put them, and a slow phone.
- **No other list is held while it is on show**, as before.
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

In the browser, docked, the conversation does move. It is on show throughout, so nothing had held it: 28 lines beside Needs you become 28 taller cards beside the
Board, under what is being read. Why the emulator's didn't move isn't known. The fix puts the list at its row wherever the system left it, so it is right either way.

## At the start of the conversation

Scrolled up as far as it goes, three more things put it elsewhere:

1. **No place was kept.** The top of the view is then in the padding past the last row, which counted as no row. Now it is that row's end, and how far past it.
2. **React Native guesses at the room of rows it has taken away.** Once questions arrive before those, it goes by the average height, on a phone too. The conversation is then drawn
   away from the sum of its rows' heights: 108 px off in the iPhone's run, as two questions came behind another tab. The list now asks where the rows are drawn (`offsetTop`) and puts the sum right by it.
3. **A slow phone was let go too soon.** Busy making the questions, it had the 0.6 s behind it before it had laid out any. With the stand-in's page 20 times slower it was in the questions again.
   The 0.6 s now start again whenever the content changes size, and two drawn frames are waited for after them.

## What changed

- **`kept-list.tsx`**: the place is where the person left the list, and isn't read again as it hides.
- **As the page shows again the list is put back by its row, then let go** 0.6 s after the last new row is laid out, not 0.6 s after the return. A slow phone makes 28 cards a few at a time.
- **The docked conversation is held on show too**, by `steady`, which only it has. It holds as rows come or go under the one being read, and as the page beside it changes how the
  questions are drawn, until 0.6 s after the last new row is laid out. It doesn't while a finger or a fling scrolls it, at rest on its newest line, or as a row is opened or written on.
- **On show nothing holds another list**, as on 26702b49c. Rows that change there move another row to the top of the view, so the place is read again once they are laid out, and a return goes to that one.
- **A row that grew or closed behind another tab did so under its title.** The distance from the row's top is kept, and the share of the row only where it wraps to a new width. In a thread too, whose rows count from their foot.
- **A row that itself moved isn't followed.** A ticket that changes group behind another tab doesn't take the Board with it: the list comes back to the rows round it that are still in place.
- **`tab-frame.test.mjs`**: the stand-in makes a tab's page when it is first shown, and doesn't hold a list still by itself, as a browser does. It now has:
  - 28 questions on an Android phone and an iPhone, with more while the conversation is hidden and while it is read. With 26702b49c's two list files Android's comes back in its questions.
  - The docked conversation on an Android tablet and an iPhone Duo, with 28 questions: the Board, Landings and Needs you, more questions beside each, a message, and a ticket opened.
    Every line stays where it was. With abd8ea0d8's list the first tap on the Board puts it in the cards.
  - The start of the conversation on an Android phone, an iPhone and a docked Android tablet, with the questions and more of them arriving, and on an Android phone 12 times slower.
    With 3d6412240's two list files it is in the questions.
  - Needs you, the Board, Landings and a ticket on an Android tablet, as on the phones, with rows arriving meanwhile.
  - From the reviews: the Board's top ticket changing rank and group, on show and behind another tab, and a landing opened where the top of the view cuts it. The offset stays.
  - A thread's messages written on behind another tab, one of them cut by the top of the view.
- **The stand-in looks once a list has been let go**, past its 0.6 s and after drawn frames. On a busy machine it looked while a new row's height was still a guess, and the
  ticket's list seemed 16 px off, on abd8ea0d8 too.
- **`parts-walk.mjs`** scrolls on until no question is in view, then compares every line exactly, as before. It fails if it can't get past them.

## Still open: other lists that are being read

- A message under the one being read, docked, that grows as it is written moves it. So do rows that arrive on a phone while its conversation is on show, and rows over the one being read in the other lists.
- In Needs you, opening an item closes the one open before it. When that one is above, the item just pressed moves up by what closed: 164 px in the test, which takes its title off the screen.

Whoever holds those has to leave the list alone when the row being read moves or opens. The first two tries here didn't, and the tests above now say so.

## What to look for in the next Native run

"Native tab bar and list" green on phone and tablet. If the tablet's is red with `nine swipes`, the walk didn't get past the questions, which says nothing about the app.
