# ov-2091: the tab bar and headers are the system's own

The rule is the owner's, of Dec 24: "I actually just want it to look native on all the platforms". The parts are the ones
[ov-2088's table](../ov-2088/README.md) chose, and the app now uses them for real, where ov-2088 only tried them in a test build.

**In short**

- **iPhone, iPad and Android have the system's own tab bar and headers.** The app draws a bar itself only on Android, where the orchestrator is docked or a phone is on its side, and in the web export used for pictures.
- **The app opens on the orchestrator on a phone.** It was the More list before. From any tab it is one tap away, and from 744 px it is docked beside the page as before.
- **Each tab keeps its page.** Another tab and back, or a turn of the device, finds the same page, the same words typed and the same place in the list.
- **The web client was already there**: a sidebar, or five tabs at the foot when narrow, with Plan first under More, in the system's font. Nothing changed; a test now holds the five.

**None of this has run on a phone, a Simulator or an emulator.** This computer has none, and it can't build either app. Only the Kotlin of our own Android module was compiled here.
The iOS and Android JavaScript was bundled, and the app's frame was run in Chrome over stand-ins that keep each system's rules.
[What only a device can show](#what-only-a-device-can-show) lists what that leaves open.

## What each device is asked for

| | Tabs | Header | Orchestrator |
|---|---|---|---|
| iPhone | The system's tab bar, in its own material, with SF Symbols | Large title that shrinks on scroll; small on a page opened from a tab | The first tab |
| iPhone Duo, open | The same bar, which iOS moves to the side | The same | Docked on the side away from the system's column |
| iPad | The system's top bar, which opens to its sidebar | The same | Docked at the right |
| Android phone | Material's navigation bar | Material's top app bar | The first tab |
| Android, docked or on its side | Our rail (our own bar at the foot on an open foldable) | Material's top app bar | Docked at the right; a rail item on a small phone on its side |
| Web client | Sidebar, or five tabs at the foot | As before | As before |

The five tabs are Home (the orchestrator), Needs you, Board, Landings and More. Five is the most a phone's bar takes, so Plan goes under More. **The app has no Plan screen yet**
(ov-2074), so there is nothing to move: `src/wiring/tab-names.ts` says where it goes, and a test fails on a sixth tab.

## Choices the ticket left open

- **The orchestrator's tab is empty, and the one pane is laid over it.** Docked or not, it is the same pane, so nothing has to be saved and put back when the device turns. This is ov-2088's design.
- **On iPhone Duo the docked orchestrator moves to the side away from the system's column.** Expo says the side bar goes to the outer edge, where the column is. With the pane there, the tabs wouldn't reach that edge.
  No source says what iOS does with a tab bar that doesn't touch the edge, so the app avoids the case. The pane leaves the system's inset on its own side.
- **Android's bar is hidden while the orchestrator is docked.** Android can't lose or gain a tab while the app runs (ov-2120), so its bar would keep a tab with nothing on it.
- **The Board's tabs scroll away with the list on iOS.** A large title shrinks only over a list that starts at the top of the page. The group heads still stop under the header.
- **A ticket opens on the tab you are on**, or on the Board's from the orchestrator or More. Back returns there.
- **Two tabs can each have a ticket open.** The docked orchestrator goes by the ticket that is showing: that ticket's question is one line beside it, and any other's is drawn whole.
- **A ticket kept on another tab isn't read.** What an agent writes on it meanwhile stays unread on every device until its tab shows again.
- **A ticket kept on another tab lets go of its terminal.** Its size, its stream and the right to type go back at once, so a desktop has the terminal at its own size and can type.
  The page keeps what was on its screen and attaches again when its tab shows. Two pages on one terminal are counted apart, so one closing takes nothing from the other.
- **A menu or dialog left open shows only over its own tab.** A notification tapped meanwhile opens its page with nothing over it, and the dialog is there again, with its words, on the way back.
- **A link to a page has its tab's first page under it.** Back from a linked ticket is the Board.
- **A screen that failed stays failed when you come back to its tab**, until Try Again. Before, coming back tried it again by itself.
- **The ticket's header says "Ticket" until the ticket is read.** It had no words, so a screen reader had nothing to say.
- **Predictive back is on**, and the app hands Back to Android when it would leave the app, so Android can show what is behind it. React Native has no way to say this, so
  the app reaches a private field of React Native's activity. If that is ever renamed, Back still works without the preview, and a test fails. Going back between two screens of the app isn't
  previewed: the navigation library's stack doesn't do that yet.
- **Sheets and menus are not in this change.** The ticket's acceptance doesn't list them, and ov-2088 gave them to ov-2093.

## What was checked, and how

| Check | Result |
|---|---|
| `test/tab-frame.test.mjs`: the app's own frame, tabs and places in Chrome, tapped and turned on both systems' rules, with a foldable and iPhone Duo | Passes |
| The same test, with a ticket open on each of two tabs, each with a question, on the app's own ticket pages | Passes: each question is whole once, and one answer is filled |
| The same test, with a link opened in the moment the window turns | Passes: the app stays where the link took it |
| The same test, with an agent writing on a ticket whose tab is hidden | Passes: it is marked read only once the tab is back |
| The same test, with a ticket's Terminal open behind another tab, and the same terminal opened on a second tab and closed | Passes: only the page on show holds the terminal, over the app's own session code and a stand-in runner |
| The same test, with Rename open as a notification opens Needs you | Passes: the dialog is only over its own tab |
| The same test, with the conversation, Needs you, the Board, Landings and a ticket each scrolled, left for another tab while agents write, and come back to (ov-2168) | Passes: each has the same line at the top. The code before ov-2168 fails, as the Simulator did |
| `test/ticket-pages.test.mjs`: two pages on one terminal, either closed first | Passes: the size, the stream and the right to type go back once, with the second |
| `test/board-list.test.mjs`: the app's own list in Chrome, with the tabs over its rows and without | Passes: only the group heads stick |
| `test/system-bars.test.mjs`: what each system is asked for; every tab and header has a name | Passes |
| `test/layout.test.mjs`: iPhone Duo's insets, with the column at each side | Passes |
| `scripts/shell-shots.mjs`, in iOS's look and Android's | All 53 pass in each. With both looks run at once this computer was overloaded and cases timed out, so those were run again a few at a time |
| The web client: types, its Glacier unit tests, and its frame, Board and Landings walks | Pass |
| `scripts/failed-screen-shots.mjs` | Passes |
| `scripts/pane-shots.mjs`, on a real runner | Not run |
| Our Android module's Kotlin, by the Kotlin 2.2.0 compiler against React Native 0.88.2 and Expo's module code | Compiles. Without React Native in the module's `build.gradle` it fails, as the review said, and `test/system-bars.test.mjs` now fails too |
| The Android app itself, by Gradle | Not built here: there is no Android SDK. The Native workflow does it, and could not be started from here (no working GitHub login) |
| Swift UI test | Not compiled here; the Native workflow does it |

VoiceOver and TalkBack read a tab's title, then its count. React Navigation gives no other way to name a tab.

## What only a device can show

1. **iPhone:** the bar's glass, each large title shrinking as its list scrolls, and the first row starting just below the title. The Board above all, whose tabs are in the list and whose group heads must stop under the header, not behind it.
2. **The keyboard:** the orchestrator's and a ticket's message box sit right on it, with the tab bar below.
3. **iPhone Duo:** that the side bar lands at the outer edge beside the docked orchestrator, and what it does on each fold.
4. **iPad:** the top bar and the sidebar in the page's part of the window, with the orchestrator docked. The system may find that part too narrow for its sidebar.
5. **Turning an iPhone:** the orchestrator's tab goes as it docks and comes back after. Look for a flash of another tab.
6. **Android:** the navigation bar's colors with a wallpaper's palette, and Back from the first tab showing the home screen under the finger.
7. **A ticket's Terminal behind another tab:** the desktop gets its size back at once, and the phone's screen is as it was left and goes on when the tab is back.
8. **VoiceOver and TalkBack:** each tab's name and count, and that pressing one of the Board's tabs keeps the reader's place.

The Native workflow's `tabs` check runs the app's own tabs now, on an emulator and a Simulator.
