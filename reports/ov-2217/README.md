# ov-2217: a polish pass over the screens the owner uses most

Home, Needs you, a ticket and the orchestrator were compared with Apple's Messages, Mail, Reminders and Settings. We found
19 flaws, and the first 12 are fixed here, most of them in the shared kit, so Board, Landings and Plan gain too. The other
seven are drafted below as tickets.

Every picture is of the app's own code, exported for a browser at a phone's size. It shows our type, spacing, colors and
words. It does not show iOS's own bars, so **flaw 12, the text under the floating tab bar, still has to be seen on an
iPhone**. What Apple's apps do is from knowledge of them, not from pictures taken for this report.

## Before and after

The top row is before, the bottom row after: Needs you, the orchestrator, a ticket, Home.

| | Light | Dark |
|---|---|---|
| iOS | ![iOS, light](ios-light.png) | ![iOS, dark](ios-dark.png) |
| Android | ![Android, light](android-light.png) | ![Android, dark](android-dark.png) |

## The flaws, by how often the owner meets them

The app opens on Needs you, so what is there comes first. The order is our judgment: nothing counts visits.

### Fixed here (before on the left, after on the right)

**1. Large filled teal buttons** (Needs you, the orchestrator, a ticket).
Apple's apps keep a large filled button for a page with little else on it, and use tinted or gray ones in a list or card.
On iOS the first answer is now tinted, at 44 points instead of 50. Android keeps Material's filled button, at 48 instead of 56.
![Buttons](01-buttons.png)

**2. Dots and times float between a title's two lines** (Needs you, Home, Plan).
Mail puts the unread dot and the time on the first line. So do we now.
![Marks](02-marks.png)

**3. A group's count is beside its name, not over the times** (every list).
Trailing details in Settings and Reminders share one edge at the right. The count now ends where the times do.
![Counts](03-counts.png)

**4. Words start on three different edges** (every list, and an open question).
In Mail and Settings a row's words, its second line and the line under it all start on one edge. One mark width now serves
every list, and an open question's text starts under its title. Links on iOS are no longer underlined.
![Edges](04-edges.png)

**5. Backticks are shown as typed** (questions, everywhere).
No Apple app shows markup. The command is now in the system's fixed-width font, without the backticks.
![Code](05-code.png)

**6. An empty band under "Reply…"** (the orchestrator, a ticket, Needs you).
A card's last button in iOS has the same room under it as beside it. It does here now.
![Reply](06-reply.png)

**7. "+212 −40" squeezes the title** (Needs you).
Mail puts such details on a line of their own. So do we now.
![Lines](07-lines.png)

**8. A ticket's state, agent, branch and age wrap in ragged columns, and Stop ends short of the edge** (a ticket).
Settings and Mail use one title and one quiet line of details. The state now has a line, and the rest is one line of words.
![Ticket](08-ticket.png)

**9. Home repeats Needs you and Landings, which are tabs** (Home).
In Apple's apps a tab's page isn't listed again inside another tab. Home now has the agents at work, Plan, the runner, the
account and this device.
![Home](09-home.png)

**10. Explanations of four lines inside rows** (Home).
A Settings row says a word or two ("Connected") and its page says the rest. So do we now; the whole sentence is still on the
Runner page. No row on Home has more than two lines of explanation, except in large text, where nothing is cut.
![Explanations](10-explained.png)

**11. Empty places look unfinished, and differ by screen** (Needs you, Board, Landings, Plan, a ticket).
Mail and Reminders center a larger symbol over a title. All five now use one style.
![Empty](11-empty.png)

**12. Text under the floating tab bar** (every list, iOS 26). **Not yet seen on an iPhone.**
Apple's bars fade or cut what scrolls under them. Ours left that to the system, and the owner could read rows through it. We
now ask iOS for its hard edge, where rows end at a line. A browser has no such bar, so this picture shows only where it is.
![Tab bar](12-bar.png)

### Not fixed here

| | Flaw | What Apple does | Picture |
|---|---|---|---|
| 13 | Board and Landings: dots and times sit between a title's lines | Mail: on the first line | ![](13-board.png) |
| 14 | A ticket's Activity: the agent's words are outside the cards, on another edge than the state above | Messages: one margin for everything said | ![](14-prose.png) |
| 15 | Account and Runner are loose text and a full-width button | Settings: grouped rows with a footer | ![](15-pages.png) |
| 16 | A ticket has two titles, its key in the bar and its name below | Reminders: one large title that shrinks into the bar | ![](16-titles.png) |
| 17 | The orchestrator opens on a wall of question cards | Messages: the conversation first | ![](17-cards.png) |
| 18 | Home's agent row says "Claude · Opus", not which ticket | Mail: the subject is the title | ![](18-agent.png) |
| 19 | The terminal's box is 8 points outside the page's margin | Settings: every group has one margin | ![](19-terminal.png) |

## Drafted tickets, in order

1. **Native: Board and Landings rows line up on the title's first line** (flaw 13)
   - Intent: Needs you, Home and Plan do this now; these two still center marks and times.
   - Acceptance: the mark and the time are on the first line at usual and largest text; Board's rows keep their fixed
     heights and scrolling place; the web's pictures don't change.
2. **Native: Home's agent row says which ticket** (flaw 18)
   - Intent: with two agents of one model, the rows look the same.
   - Acceptance: the ticket's title is the row's title, and the agent and what it is doing are the line under it; an agent on
     no ticket shows its own name.
3. **Native: a ticket's Activity has one margin** (flaw 14)
   - Acceptance: the agent's words, notes and cards start on one edge, as on the orchestrator; a quiet note has no empty
     column where a mark would be.
4. **Native: the orchestrator opens on the conversation** (flaw 17)
   - Acceptance: questions that wait are one line that opens Needs you, or only the newest is a card; the picture shows the
     last message without scrolling. This changes layout, so the owner picks one from two pictures first.
5. **Native: a ticket has one title** (flaw 16)
   - Acceptance: iOS uses its large title, which shrinks into the bar; the key is in the quiet line under it; Android uses
     Material's top bar.
6. **Native: Account and Runner as grouped lists** (flaw 15)
   - Acceptance: state, address and actions are rows in groups, with explanations as a footer; no developer address is shown
     to someone who isn't connected.
7. **Native: the terminal keeps the page's margin** (flaw 19)
   - Acceptance: its box lines up with the tabs above it, with the same number of columns or one fewer.

## Choices

- **Tinted on iOS, filled on Android.** Each is its system's own style for a button in a card. The Send button and the
  person's own messages stay filled, as in Messages.
- **Twelve fixed, not ten.** The last two were small and in the same shared code.
- **Home loses its first three questions.** The count is on the Needs you tab, and the app opens there.
- **"The runner" is now "Runner"**, in the row and on its page, as Settings names things.

## Checks

| Check | Result |
|---|---|
| Native typecheck | passes |
| Native tests | 474 pass, 19 fail, 8 are skipped. All 19 are the update-signing sandbox's (`sign.test.mjs`, `sign-proof.test.mjs`), since bwrap can't run in this session |
| Every screen, both looks, light and dark, usual and largest text | pass |
| Window checks at every size, both looks | pass |
| iPhone Duo's two columns and folding (`duo-shots.mjs`), both looks | pass |
| Web stories against their stored pictures, 1,256 views | pass: the web is unchanged |
| Web unit tests (821 and 49), typechecks, lints | pass |
| Rust client's `glacier` tests, which cover the changed words | 72 pass |

These were run after a rebase onto ov-2205 (pictures in the conversation) and ov-2216 (iPhone Duo's two columns). The pictures
above were taken before it. ov-2216's page for one question or landing has the same buttons, edges and empty style.

One check had a fault of its own, fixed here: the every-screen check counted the unseen space where a line breaks as cut-off
text.
