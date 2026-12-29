# ov-2223: the second polish pass

Three of the four follow-ups from ov-2217 are fixed. The fourth, how the orchestrator opens, changes layout, so it waits
for your pick between the two pictures below.

The pictures are of the app's own code, exported for a browser, as ov-2217's were. They don't show the systems' own bars,
and nothing here was tried on a device.

## Pick one: how the orchestrator opens

Today the questions that wait are full cards under the conversation. The stand-in runner has 27 of them.

- **A: one line.** "27 questions wait", which opens Needs you.
- **B: the newest card.** The newest question as a card, and one line for the other 26.

![Light](layouts-light.png)
![Dark](layouts-dark.png)

iPhone Duo's two columns, and the largest text:

![Duo](layouts-duo.png)
![Largest text](layouts-large.png)

**We recommend A.** It shows the last message with room to spare. B doesn't meet "the last message without scrolling" on
Android, where the card and the three landing lines fill the screen, and only partly does on iOS. A costs one more tap to
answer from here. At the largest text neither shows the last message.

Each is a patch against this branch, `layout-a.patch` and `layout-b.patch` (`git apply reports/ov-2223/layout-a.patch`).
They are for these pictures: before either lands, its words move to the core, which has none for this yet, and it gets a
test.

## Fixed

**Board and Landings: the mark and the time are on the title's first line** (flaw 13). Board's rows keep their fixed
heights. At the largest text the age goes under the title, as it does on Needs you, Home and Plan.

![Board](board.png)
![Landings](landings.png)

**Home's agent row says which ticket** (flaw 18). The ticket's title is the row's title, and the agent and what it is doing
are under it. An agent on no ticket shows its own name. (The stand-in runner gives ov-1951 one title on the Board and
another on its page, so the two differ in the two-column picture.)

![Home](home.png)

**A ticket's Activity has one margin** (flaw 14). What the agent says starts on the cards' edge, and a quiet note has no
empty column.

![Ticket](ticket.png)
![A quiet note](ticket-quiet.png)

iPhone Duo's two columns:

![Home, two columns](duo-home.png)
![Board, two columns](duo-board.png)
![Landings, two columns](duo-landings.png)

The largest text:

![Largest text](large.png)

## Checks

| Check | Result |
|---|---|
| Native typecheck | passes |
| Native tests | 493 pass, 19 fail, 8 are skipped. All 19 are in `sign.test.mjs` and `sign-proof.test.mjs`, whose sandbox can't run in this session, as in ov-2217 |
| Every screen, both looks, usual and largest text | pass |
| Window checks, both looks | 61 pass each. An iOS run while the machine's load was about 25 failed on page-load timeouts |
| iPhone Duo's two columns and folding, both looks | pass |
| Web unit tests (821 and 49), typechecks, lints | pass |
| Web stories against their stored pictures, 1,256 views | pass: the web is unchanged |

The window checks' Landings column test now looks inside the box that lines a row up.
