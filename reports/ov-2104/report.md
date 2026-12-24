# ov-2104: the owner's day in the iPhone app

[ov-1923](../ov-1923/README.md) walked nine flows on the web. This is the same walk in the iPhone app, at three sizes,
plus a second workspace, attaching a file, and coming back after seven days.

**The daily work holds up.** Answering a question, messaging the orchestrator, starting an agent, watching a landing and
reviewing a change all work in the app, in as few taps as the web or fewer. Four things still send the owner to Safari or leave them stuck:

1. **When the phone isn't connected, the screens in daily use don't say so.** After seven days, Needs you, the Board
   and the orchestrator only show a spinner. Opened with no network, Needs you does the same.
2. **No photo or file can be attached.**
3. **Only the runner's first workspace opens.** The owner's runner has four, all named "Main".
4. **A ticket in any other workspace says "No agent is working on this ticket" while one is.** It offers Start agent, and
   pressing that does nothing.

**Notifications keep coming after seven days, but say less.** Without another passkey prompt, one about something that needs
the owner still buzzes, but says only "Something needs your attention." Landings, main going red and work resuming aren't
sent at all. If the owner signed in around Dec 23, that starts around **Dec 30**. Pressing Connect then brings
both back from then on, for one prompt, so there is nothing to do beforehand. (Read in the code, not walked.)

## Taps, waits and dead ends

Each figure is the same at iPhone Duo folded, open and 390 px, unless it says otherwise. "Prompts" are passkey prompts.
Waits are to a runner on the same computer, so they leave out a mobile network's delay. In the App column, a wait after a tap runs from
the finger's touch to the result on screen. **The web's waits after a tap are lower bounds,** so don't compare the two to the tenth of a second
([why](#how-the-waits-compare-with-ov-1923s)).

| Flow | App | Web, ov-1923 (Dec 17) | Web since |
|---|---|---|---|
| 1. Sign in and connect, up to Needs you | 6 taps, the sign-in sheet, 2 prompts. **Dead end** if no browser has saved the runners: it sends you to Safari | laptop 7 taps, 3 prompts, 2.3 s; tablet 3 taps, 2 prompts | laptop 6 and 2, tablet 2 and 1 (ov-2036) |
| 2. Add a runner | 6 taps, 1 prompt, **1 step in Safari**, 1 at the runner. **Dead end:** the app has no Add a Runner | phone 6 taps, 2 off-device steps, 1 prompt, 1 dead end | laptop 4 taps, 1 prompt (ov-2036) |
| 3. Add a browser | **Dead end:** the app can't let another device in, or list devices | phone 10 taps, 2 off-device steps, 3 prompts; laptop 5 taps, 1 prompt | phone 8 taps; Devices is 1 tap from Settings (ov-2037) |
| 4. Talk to the orchestrator | 2 taps (open: 1, it is beside the page); 1.8 to 2.2 s from Send until the message shows | phone 3 taps, 3 dead ends; laptop 4 and 2; tablet 4 and 3 | no extra tap after Send (ov-2034) |
| 5a. Start an agent, from the Board | 4 taps; its terminal opens 0.2 to 0.5 s after Start agent | laptop 11 taps, 1 dead end, 3 confusions | 2 taps from the open ticket (ov-2033), as in the app |
| 5b. Read a ticket's progress | 5 taps for all tabs | tablet 5 taps, 2 dead ends, 1 confusion | |
| 5c. Watch it land | 1 tap, 0.3 s from the runner opening it | phone 2 taps, 0.8 s (checked up to 0.5 s apart) | |
| 6. Review a change, from Needs you | 2 taps to the diff, 1 more to approve. Asking for changes: 4 taps and a line of text | 8 to 9 taps, 2 dead ends on each device | 2 taps to the diff, 1 to approve (ov-2032) |
| 7. See what needs me and answer it | 3 taps; the answer leaves the list and the badge follows within 0.1 s | 3 taps, under 0.1 s (lower bound); the Board's count disagreed | the counts agree (ov-2039) |
| 8. Come back after sleep | No tap, but **9 s** after a 20 s loss and **16 s** after 75 s. **Dead end meanwhile:** nothing says the list is old | 1 tap, 0.3 s | |
| 9. Come back after a day away | 2 taps, no prompt. It opens on a menu, not on what's waiting | 1 tap, under 1 s (lower bound); dead ends on phone and laptop | |

| Asked for by this ticket | App | Web |
|---|---|---|
| Come back with no network | **Dead end:** Needs you spins with no reason given. The list came 7 s after the network did | not in ov-1923 |
| Come back after seven days | **3 dead ends** (Needs you, the Board, the orchestrator). The shortest way back, counted from the walk's steps, is 4 taps and 1 prompt: open, the runner, Connect, Needs you. Looking at the three empty screens first makes it 8 (open: 7) | 1 passkey prompt (ov-1899) |
| A second workspace | Its questions are in Needs you, and answering one works. **3 dead ends:** no way to its Board or orchestrator, and its tickets can't see their agents | a workspace switcher, in the sidebar and Search |
| Attach a file | **Dead end** | the message box takes files |

The app counts opening it as a tap, and so does ov-1923's day-away figure. "Web since" comes from those tickets' own reports: I didn't
walk the web again. The Web column of the second table is ov-1899's report and the web's code.

## What the walk found

**Coming back after seven days.** The app opens on its menu, where the runner's row says "This phone has no current key
for the runner. Connect to use your passkey." That part is clear. The other tabs never say it:
[Needs you](shots/folded-week-02-needs-you-after-8-s.png) reads "Reading what is waiting…" for as long as you look, and
[the Board and orchestrator](shots/open-week-03-the-board-after-3-s.png) spin too. The Needs you badge is gone, so the
app looks as if nothing is waiting. [Connect](shots/folded-week-06-the-runner.png) then works: connected 0.2 to 0.3 s after the tap, with a stand-in for the passkey sheet.

**Sleep and lost connections.** The app reconnects by itself, but it waits longer after each failure: 1, 2, 4, up to 30
seconds (`runner/link.ts`). Coming back to the app doesn't cut that wait short, so waking it can take up to 30 s. While it
waits, [Needs you](shots/390-sleep-01-asleep-on-needs-you.png) shows the old list as if it were current. An answer pressed
then does come back with "That answer didn't reach the runner. The item is back." That is right, but the line
stayed on the screen after the phone had reconnected, until the walk left it.

**A second workspace.** Needs you covers every workspace, and answering there works. Beyond it:
- The app always uses the first workspace the runner names, and [nothing changes that](shots/390-workspace-13-the-runner.png).
  Its line reads "Workspaces: Main, Main." On the owner's runner it would read "Main, Main, Main, Main".
- [A ticket in the other workspace](shots/390-workspace-06-its-terminal-tab.png) says no agent is working on it. The same kind of
  agent [in the first workspace](shots/390-workspace-10-terminal.png) shows its terminal. Pressing Start agent changed nothing
  on screen, and the ticket's record showed no second agent.
- From the code: tapping a notification about another workspace's landing or finished turn opens the first workspace's Board or orchestrator.

**The first screen** is a [menu](shots/390-sign-in-01-open-the-app.png) whose lines are notes to developers, such as "The one screen: React
Native here, react-native-web on the web". After connecting, the app lands on a status page, not on Needs you.

**Notifications after seven days** (from the code). The runner seals the details of each notification to keys that are still
live (`enrollment/notice_keys.rs`, `recipients`). With no live key on the phone
(the relay's `app-push.test.ts` covers a phone with no key):

| About | What the phone gets |
|---|---|
| Something needs the owner | "Something needs your attention.", without saying what. A tap opens Needs you, not the item |
| The orchestrator finished | "Its turn ended. Open Far Cooler to read it." |
| A landing, main going red, work resuming | Nothing: the fixed words would say nothing, so the relay skips this phone (`sealedOnly` in the relay's `web-push.ts` and `app-push.ts`) |

Until ticket 1 lands, the Needs you that a tap opens is the endless spinner above. Using the app doesn't extend a key, and while it is
connected the app offers no way to renew one. Connect, once the key has ended, makes a new one.

**Also missing, with a ticket already:** the Plan (ov-2074).

### How the waits compare with ov-1923's

- **This walk** times a wait from the touch, as the page itself notes it, and looks for the result about every 10 ms. Nothing else happens in between.
  An earlier version of this report started the clock only after a 350 ms pause and a screenshot, so its waits after a tap were too short.
  These figures replace them.
- **ov-1923's walk** also starts its clock late. After a tap it takes a screenshot and reads the page before a wait begins, and it doesn't record how long
  that took. It has no 350 ms pause, but each touch is followed by 150 ms that count as the tap's time, not the wait's. So its waits after a tap are
  shorter than what the owner sees. This affects its "under 0.1 s" (flow 7) and "under 1 s" (flow 9).
- **Checked less often:** ov-1923 looked for most results at growing gaps, up to 0.5 s apart, so its longer waits can also read up to 0.5 s too long. That is why
  the web's landing says 0.8 s, as this report did before. The app's 0.3 s doesn't show that the app is faster.
- **Not affected by the late start:** ov-1923's 0.3 s after sleep, 2.3 s at sign-in and 0.8 s for the landing. None of them starts after a tap's screenshot.
- **What still holds:** the taps, prompts and dead ends, and the app's 9 s and 16 s after sleep, which are far longer than either error.
- **How steady they are:** the table has one full run at each size, on a computer busy with other work. In eight more runs of some of these flows the message took 0.4 to
  3.9 s, the terminal 0.2 to 1.7 s, and the answer up to 0.11 s. Read them as rough sizes, not limits.

## What must work before a day without Safari, in order

Tickets 1 to 4 are the must-haves. 5 isn't: without it, what needs the owner still buzzes, and one prompt brings the rest back.
6 and 7 make every return quicker. 8 and 9 matter only when setting something up, which
also needs a computer at hand, so they can wait until after Jan 6. Each is sized for one review. ov-2104's constraints rule out
changing the live Board, so none of them is filed yet.

### 1. Native: every screen says when the runner isn't connected, and can connect
*Done in ov-2111: [what was built and walked](../ov-2111.md). The findings above are from before it.*

- **Why first:** it turns every "the app is broken" moment into one tap. The owner will meet it around Dec 30.
- **Acceptance:**
  - Needs you, the Board, Landings, a ticket and the orchestrator each show the connection's own sentence while it is lost
    or stopped, from the same source as The runner. No spinner outlasts a failed connection.
  - Where the passkey is needed, Connect is on that line, and the owner stays on the screen they were on.
  - A list already read stays, and is marked as not current. "That answer didn't reach the runner" goes once connected again.
  - `app-walk.mjs`'s `offline` and `week` flows show no endless spinner at the three sizes. After seven days: 3 taps and 1 prompt to Needs you.

### 2. Native: attach a photo or file to a message
- **Why:** a screenshot is how the owner shows what is wrong, and on the phone nothing else can do it.
- **Acceptance:**
  - The orchestrator's message box and a ticket's take photos and files, show each by name, and can remove one before sending.
  - They arrive as the web's do, with the web's limits. A refused file says why, and the text stays.
  - The bridge now carries files, with a test. `app-walk.mjs`'s `attach` flow sends one.
- **Note:** a picker is native code, so this needs a new TestFlight build. If it is more than one review, split off the ticket's box.

### 3. Native: switch workspace
- **Why:** three of the owner's four workspaces can be reached only through a question.
- **Acceptance:**
  - The workspace's name is on the Board and the orchestrator, and opens a list. Choosing one changes both, and the app remembers it per runner.
  - Workspaces that share a name are told apart by their repository: never "Main, Main".
  - A tapped notification opens its own workspace.
  - `app-walk.mjs`'s `workspace` flow reaches the second workspace's Board in 2 taps from the first's.

### 4. Native: a ticket in another workspace shows its agent
- **Why:** it states something false about running work. It is separate from 3, because Needs you opens such tickets without a switch.
- **Acceptance:**
  - A ticket opened from Needs you shows its agent and terminal, whatever workspace the app is on. A test covers two workspaces.
  - Until the agents have been read, the Terminal tab says so and doesn't offer Start agent.
  - A Start agent that can't start one says why.
- **Check first:** whether the web's ticket page does the same, since they share the core.

### 5. Native: renew the phone's key before its seven days end, so notifications keep their details
- **Why:** after seven days a notification no longer says what needs the owner, and news of landings, a red main and resumed work
  stops without a word. It comes after the must-haves because every item in Needs you still buzzes, and with ticket 1 the
  way back is one tap and one prompt. It comes before 6 and 7 because they save seconds, while this news never arrives.
- **Acceptance:**
  - In a key's last two days, the app offers to renew it, with one passkey prompt. Renewing gives another seven days.
  - After renewing, notifications still name the item, and landings, a red main and resumed work still arrive, with no gap at the old key's end.
  - The phone shows one local notification a day before the end, even if the app stays closed. It says what will be missing. Renewing cancels it.
  - Not renewed, what needs the owner still arrives in the fixed words, as now.
  - The seven-day limit and what a key can do are unchanged. A key still can't renew itself. The security review passes.
  - Tests with a fake clock cover the offer, the notification and the renewal.

### 6. Native: coming back to the app reconnects at once
- **Acceptance:** when the app comes to the front, or the network returns, it dials without waiting and starts the delays again
  from 1 s. A test with fakes shows it. It doesn't dial while in the background, and doesn't dial a runner that waits for the passkey.

### 7. Native: the app opens on Needs you
- **Acceptance:** with a runner in use, opening the app and connecting both land on Needs you. With none, it opens on
  signing in. More keeps its list, in words for the owner. A tapped notification still wins.
  `app-walk.mjs`'s `day` flow takes 1 tap.

### 8. Native: save and add a runner without Safari
- **Acceptance:** with no saved runners, the app offers to add one: it shows the command, compares the codes, and signs the runner's
  key with the passkey, as the web does. The security review passes. Split saving from adding if it is more than one review.

### 9. Native: Devices
- **Acceptance:** Account lists this account's devices as the web does, lets a new one in with the same code check, and can remove one.

## What only the owner's phone can show

1. **A notification arrives with the app closed and the phone locked,** and tapping it opens that question.
2. **Waking after an hour locked.** How many seconds until Needs you is current? iOS stops the app in the background, and this walk couldn't.
3. **Connecting on mobile data,** and moving between Wi-Fi and mobile data with the app open.
4. **Folding and unfolding the Duo in the middle of a message.** Is the text still there, and does the keyboard leave Send in view?
5. **The first passkey prompt after seven days,** around Dec 30: does Connect bring the sheet, and do notifications name the item again after it?

## How it was walked

- **The app's own code** at `e06d27837`: its React Native screens, exported by Expo for a browser, with the web module that dials the runner.
  It ran in headless Chromium with touch, **not on iOS**. Sizes: 390 × 844, and iPhone Duo folded (466 × 678) and open (669 × 951)
  with the system's 84 pt column.
- **Real behind it:** WebRTC, `sshd`, two throwaway runners with session keys they issued, tmux and Claude Code. The live runner was only read: its list of
  workspaces and its open tickets.
- **Stand-ins:** the Keychain, the sign-in sheet, the Secure Enclave and passkey, the relay, and Claude's model. React
  Navigation's native link handling replaced its web one.
- **Sleep** was the relay failing and the connection cut for 20 s and 75 s. **Seven days** was the key's end moved into the past on
  the phone and its line removed on the runner.
- **A tap** had to land on something visible and uncovered. Every step succeeded in the final run at each size, with no page errors. The screenshots are from the run before it, which had the same steps.
- Not covered: long threads, many tickets, a landing that fails, and a ticket's ⋯ menu.
- `flows.json` has every step, time and note. `since: tap` marks a wait timed from the touch, and `already` one whose result was there before it began.
  Don't use its "a reply" times: the orchestrator may still have been answering something earlier. `src/app-walk.mjs` says how to run it again.
