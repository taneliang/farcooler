# ov-2224: one title on a ticket, Account and Runner as grouped lists, and the terminal on the margin

Flaws 16, 15 and 19 of [ov-2217](../ov-2217/README.md). Each picture has before on the top row and after on the bottom:
iOS light, iOS dark, Android light, Android dark.

The pictures are of the app's web export at a phone's size and at iPhone Duo's, on its side. Before is 25ccdf2d, and
after is this branch with all its code. The export draws neither system's own bars, so **iOS's large title is not in any
of them**: every header shows a small one. The signed-in Account page and the connected Runner page are from a
picture-only build of both, with a made-up phone and runner, which isn't committed.

| | Phone | iPhone Duo, two columns |
|---|---|---|
| A ticket | ![](ticket.png) | ![](duo-ticket.png) |
| Its Brief | ![](brief.png) | |
| Its terminal | ![](terminal.png) | ![](duo-terminal.png) |
| Account, signed in | ![](signed.png) | ![](duo-account.png) |
| Account, signed out | ![](account.png) | |
| Runner, sample data | ![](runner.png) | ![](duo-runner.png) |
| Runner, connected | ![](connected.png) | |

In two columns a ticket's title is small on iOS, as every other title there is (ov-2228); it is large only where the page
has the window. In the Duo's second column the export's own header lets a long title run under the ⋯ button, on the
Android look too; a system's bar cuts it before the button.

## To check on a phone

- **The large title shrinking.** UIKit shrinks it by itself only for a list that starts the page. A ticket's lists start
  under its tabs, and the Activity is upside down, so the page tells the header when to shrink: after 60 points of
  scrolling, and large again at rest. It changes in one step, not gradually with the finger. The Terminal and Changes tabs
  keep a small title. The header gives back about 52 points as it shrinks. The Activity stays where it is meanwhile, its
  newest lines by the message box; before, it was put back by its top row and undid the scroll
  (test/kept-list-page.test.mjs). So the keyboard opening keeps the newest lines too.
- **A long name is cut.** Both systems' headers give a title one line. The whole name is now the first row of the Brief.
- Account and Runner under iOS's header, and in large text.

## What changed beyond the three

- The Runner page no longer tells someone who isn't connected to open a developer link, and Home's runner row shows no
  address until it is connected.
- Stop is beside the ticket's state, where the title was.
- The terminal has the columns it had, or one fewer: 46 at a phone's width in these pictures, as before, and in Duo's
  second column 44 from 44 on iOS and 43 from 44 on Android. At a 24 px margin its text is 4 px from the box's left edge.
- A settings row's value may take up to 70% of the row, so the runner's address stays on one line.
