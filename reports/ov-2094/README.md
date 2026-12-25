# ov-2094: the orchestrator's conversation

The rule is the owner's, of Dec 24: "I actually just want it to look native on all the platforms". The parts are the ones
[ov-2088's table](../ov-2088/README.md) chose, laid out from [Floe](../ov-2081/README.md).

**In short**

- **Your messages** are bubbles in our teal, at your side. The orchestrator's are plain text on the page.
- **A question is a card with full-size answers**, the same buttons as on Needs you. You answer it there, without leaving the conversation.
- **The message field grows** with what you type, then scrolls. It keeps to six lines, or fewer on a phone on its side.
- **Send and Stop each show when they are under way**, with a spinner, and take no second press. Retry sends again, so the spinner is in Send.
- **Agents at work and landings** are rows in one card on a phone, like the Board's.

**None of this has run on a phone, a Simulator or an emulator.** This computer has none. Neither app was built here. Both apps' JavaScript was bundled.

![The conversation in iOS's look](ios.png)

![The same in Material's look](android.png)

![The same on the web](web.png)

The first two are the app's web export in Chrome, on made-up data. The colors, sizes and layout are right. The typeface, the header and the bars are not a phone's.

## What each platform does its own way

| | iPhone and iPad | Android | Web |
|---|---|---|---|
| **Your message** | Round on every corner | A small corner at your side | A small corner at your side |
| **Message field** | A white capsule with Send in it, and + in a circle beside it | A tonal field with + in it, and Send beside it | One framed box, as before, rounder. Its corners are the same at every width, so scrolled words stay clear of them |
| **Answers** | 50 pt, round ends | 56 dp, tonal, with a ripple | 36 px, and 44 on a phone's browser |
| **Agents, landings** | One inset card with lines | Material's cards, close together | Dense rows with hover, as before |
| **Spinner** | iOS's | Material's current one | Ours |

## Sending, retrying and stopping

| When | What shows |
|---|---|
| Nothing typed | Send is there, gray |
| Sending | A spinner in Send. The words stay in the field until the runner has them |
| Not sent | The reason in red, and a Retry button with its icon. The words stay |
| Retry pressed | The red line and Retry go, and Send has the spinner. If it fails again, they are back |
| The orchestrator is working, nothing typed | Stop, a dark circle, in Send's place |
| Stop pressed | A spinner in it until the runner has it. If it fails, the reason in red |
| An answer pressed | A spinner in that answer. The others wait |

## Choices I made

- **The orchestrator's replies have no bubble.** They are long, with lists and code, and Floe draws them plain.
- **No message bar above the tabs.** ov-2088 suggested adding it here, but this ticket's acceptance doesn't ask for it, and Home is one tap away. It needs its own ticket if you want it.
- **Reply on a question still goes to the message field**, so it is a message to the orchestrator. On Needs you it is a written answer to the question. Changing that is behavior, which this ticket keeps.
- **Only a question's first paragraph is bold.** The rest reads as text.
- **A ticket's page gets the same** question card, message field and file rows, because it shares them. Its own bubbles and Not sent line are ov-2093's.
- **Files alone in your message no longer draw an empty bubble in the app.** Each file is a row with its name.

## What was checked

| Check | Result |
|---|---|
| The app's tests, after the rebase | 425 pass, 6 skipped |
| `shell-shots.mjs`, every case, in iOS's look and Android's | Pass. New: the conversation at four sizes, light and dark. It measures the bubble, the card and the growing field, then sends, fails, retries, stops and answers. Send and Stop are pressed over 44 pt, or 48 dp, to their edges |
| `failed-screen-shots.mjs` | Pass. Its count of filled buttons looks at the box round a button now, where ov-2093 put the fill |
| Web walks: the conversation, Needs you, a ticket | Pass. New: the field growing, with and without the browser's own support for it, and its words clear of its corners when it is full |
| The field in Firefox 157 and WebKit 27.2 | Grows and stops as in Chrome |
| Web: 778 unit tests, 1,272 story checks, the budget's counts | Pass |

- **This was rebased onto ov-2170 (lists keep their place) and ov-2093 (the ticket page and Landings).** Its button and spinner are ov-2093's now, with a mark
  added for Retry, and the marks beside agents, landings and questions are the kit's: an agent's progress is gray, not teal. After the rebase every row above ran
  again but two: the field in Firefox and WebKit, and the 1,272 story checks with the budget's counts.
- **`test/tab-frame.test.mjs` passes.** So a conversation keeps its line behind other tabs, and docked as its questions change.
- **One `shell-shots` case failed once** (iPhone Duo folding), with three jobs running at the same time. It waits a fixed 0.9 s after each fold. It passed in the other full runs, and three times out of three alone.
- **After the last rebase, iOS's look failed one whole run**: every case timed out opening its first page, beside two other jobs. All 61 passed when it ran alone.
- **Speed was counted, not timed.** The budget's timings need a quiet computer.

## What only a device can show

1. **The field growing as you type**, first: that each phone's own text view grows a line at a time, stops, and scrolls, with the keyboard open.
2. That one line of text is level with + and Send, at the usual text size and at the largest.
3. Android's small spinner inside Send, Stop and an answer. It is Compose's, 20 dp, and has never been drawn on a phone.
4. The ripple on Send, answers and rows, and that it stops at their round corners.
5. VoiceOver and TalkBack: that Send, Stop and an answer say they are busy.
6. Selecting words in a teal bubble: that iOS's selection color shows on it.
7. That Send and Stop take a press at the edge of their 44 pt, just outside the circle.
8. That + is a full circle beside iOS's field, now that SwiftUI's menu draws round it.
