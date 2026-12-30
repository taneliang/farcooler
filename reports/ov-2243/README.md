# ov-2243: one workspace's lists beside their details, with its chat over them

**Nothing here has run on a Mac, a Simulator or a device.** The pictures and walks are the
app's own React Native tree in Chromium, on stand-in data, at each device's size. The bars and
the strip in them are the ones we draw. On iOS 26 and later both are the system's.

The model is [docs/app-navigation.md](../../docs/app-navigation.md) (ov-2242). The app now moves by it.

| Acceptance item | State |
|---|---|
| Every row about one workspace holds, with one column and two, walked by a script | Done in Chromium. `scripts/nav-walk.mjs` does 1,029 actions at the sizes of the Duo, iPads, phones and Android, in both looks, and compares what shows with the model after each |
| The chat is at a comfortable width on the open Duo; the strip and going back follow the finger, and both sides stay as they were | Done, shown in Chromium: 672 points at most. How it feels under a finger needs a device |
| The strip is the system's own bar accessory where it has one, and speaks plain words | Written for iOS 26 and later (`strip.tsx`). Drawn at the list's foot elsewhere. **Not seen on iOS** |
| No code puts the orchestrator in a column of Work in the app; the lines saved are named | Done, below |
| Before and after at the Duo's sizes, light and dark | Below |

## Before and after

Before is main with ov-2236's message box. Each picture has before at the left and after at the right. The chat's has a third: over the work, from the strip.

Open, on its side (951 × 669):

![Needs you](shots/side-needs-light.png)
![Needs you, dark](shots/side-needs-dark.png)
![A ticket from the Board](shots/side-board-open-light.png)
![A ticket from the Board, dark](shots/side-board-open-dark.png)
![The chat](shots/side-chat-light.png)
![The chat, dark](shots/side-chat-dark.png)

Open, upright (669 × 951):

![Needs you](shots/upright-needs-light.png)
![Needs you, dark](shots/upright-needs-dark.png)
![A ticket from the Board](shots/upright-board-open-light.png)
![A ticket from the Board, dark](shots/upright-board-open-dark.png)
![The chat](shots/upright-chat-light.png)
![The chat, dark](shots/upright-chat-dark.png)

Folded (466 × 678):

![Needs you](shots/folded-needs-light.png)
![Needs you, dark](shots/folded-needs-dark.png)
![A ticket from the Board](shots/folded-board-open-light.png)
![A ticket from the Board, dark](shots/folded-board-open-dark.png)
![The chat](shots/folded-chat-light.png)
![The chat, dark](shots/folded-chat-dark.png)

Half folded, after only:

![The chat both ways, and Needs you](shots/half-folded.png)

## The lines saved

These are gone from `services/native/src`, with what they did:

| File | Lines | It was |
|---|---|---|
| `screens/Meanwhile.tsx` | 76 | what filled Needs you beside the docked chat |
| `wiring/pane.tsx` | 68 | the orchestrator's box and head in a column |
| `wiring/linking.ts` | 45 | links by React Navigation's own state |
| `wiring/opening.ts` | 38 | where a row opened, by what was in the second column |
| `wiring/question.ts` | 32 | which column drew a question |

The orchestrator's part of `columns.tsx` (59 lines fewer), `shared/Frame.tsx` (42),
`layout.ts` (25) and `tab-names.ts` (32) went too. `Frame.tsx` is the web client's alone now.
With the chat, the strip, the finger and the model's wiring added, the app and glacier-core together
are a little smaller than before. `scripts/pane-shots.mjs` (225), which only drew the docked pane, is gone.

## Choices made

- **Half folded, the chat has one side of the fold.** It takes the part a ticket has: past a fold that
  runs down, and over one that runs across. Flat, it crosses the fold, as the sketch has it.
- **A ticket's `?tab=` in a link still opens that part.**
- **A landing's Retry and ⋯ are on its page.** A row only opens.
- **A half-folded ticket gives its lower part 224 points, not 176,** so its message box stays off the fold.
  A question over it then scrolls to its answers.

- **A question waits for its workspace's agents.** One that an agent asked with no ticket may be the
  orchestrator's, and only that workspace's Agents list says so. Until it is read the question is no row,
  isn't counted, and doesn't open by itself; an otherwise empty list says it is loading. Only a question
  the person opened gives way to the chat.
- **Ask changes the message only on a ticket.** There it starts with that ticket once, in place of the key an
  earlier Ask put there. Anywhere else Ask is the strip's tap, and the message stays as it is.
- **What the orchestrator waits on in its terminal is a row of Needs you, and counts.** With only an Open
  there is nothing to answer in the chat, which has no line for it. So it is a row at once, too, whoever's it is.
- **A workspace made while the app is connected** is found by asking the runner for its workspaces again
  (`linkSpaces`), when a link or a question names one it hasn't. The app asks once for each by itself, and at
  every tap. A link to one that is gone still moves nothing, as Workspaces has no screen yet.
- **Only the placeholder's work is carried over** to the runner's first workspace. One that is removed takes
  its own with it.

## Seen on the way

- The first build of the chat put its message box under an iPhone's keyboard by the height of the
  chat's head. `duo-shots.mjs` now holds the chat to the window's top, where a keyboard is measured from.
- With ov-2236's message box under it, three things needed fitting: a reply at a ticket's top is scrolled clear of the tabs
  and the keyboard, and grows to half of what is there; the chat's fades keep their height while it is out of sight, or the
  line being read moved; and a question in the chat stays a line, where ov-2236 had its card.

## Still to come

- Workspaces, the first level, and the chats in it. Until then a menu changes the workspace.
- The chat's full screen beside Workspaces.
- The strip's sideways swipe and long press.
- On a Mac: `FrameTests.swift` was changed for the new design and has not been compiled. `FC_SWIFTC=swiftc npm test` tries it.
