# ov-1923: the owner's day, end to end, on phone, tablet and laptop

The first weekly UX flow review (owner, Dec 17). It walks the owner's real flows, not single screens. ov-1918 covers
per-screen polish, and this report repeats none of its findings except where a flow is blocked by one; those are
marked **Dup**.

**Summary.** Nine flows were walked, 24 walks in all. Two of them hold up well: answering what needs the owner
(3 taps on every device, and every device's count updates within a second), and coming back after sleep (0.3 s, no
tap, no passkey). The worst friction is in the work itself:

- **Reviewing a change is a dead end on every device.** Needs you says "Ready for review", but the ticket has no
  Changes tab. Its diff can only be reached through Search → New Terminal → repository → worktree → Review Changes,
  which takes 8 or 9 taps and a typed search. The diff has no Approve and no comment.
- **Starting work on a ticket happens away from the ticket.** The Board can't make a ticket. A ticket's Terminal tab
  says "No agent is working on this ticket" and offers nothing. The agent that New Terminal starts isn't tied to the
  ticket.
- **Only the device that started the orchestrator can talk to it.** On the phone and tablet, a message sits in the
  composer under "Another client is writing to this terminal.", and Retry is the only action.
- **Adding a runner lands on a dead end.** The first screen afterwards, on laptop and phone, is a black terminal
  saying "This workspace is no longer on the runner.", under a workspace named by a raw UUID.

Review only: no product code changed. The walk that took the screenshots is in `src/`.

## How it was walked

- **The build and the runner.** The canary client at `d197eb891` (`dist/` with the real wasm), under production's
  CSP, was served through `services/web/test/browser/app-host.mjs`. It dialled a real `sshd` through the WebRTC stub.
  Behind sshd was the disposable workday runner (`web_workday_runner`: a real `farcoolerd` with tmux, a git repo, a
  checkout with a commit, a lost agent, a decision and a landing). The walk ran in app-host's **joining** mode: sshd
  runs the forced command the runner's own fence writes, and the relay's join routes are stubbed. That is what makes
  `farcooler join`, session keys and approval from another device work as in production. A second runner,
  build-box, was started for "Add a runner".
- **Three devices at once,** each a browser with its own profile and virtual authenticator:

  | Device | Size | Input | Passkey |
  |---|---|---|---|
  | phone | 390 × 844 | touch (CDP touch events, coarse pointer, mobile metrics) | its own, never synced |
  | tablet | 820 × 1180 (iPad portrait, between the 768 rail and the 1100 pane) | touch | the laptop's, synced as iCloud Keychain would |
  | laptop | 1280 × 800 | mouse and keyboard | its own |

- **As a person does.** Each step taps what is on screen. A screen is reached through its visible link first, then
  the phone's More sheet, then Search, and the report notes when Search was the only way. A tap on something covered
  by a pane or sheet fails, as a finger's would. The owner then closes the cover, and that tap is counted too.
- **Counted per walk** (`flows.json`, `totals.json`):
  - taps (clicks with a mouse), typed fields and key presses;
  - **off-device steps**: anything done at a runner's terminal or on another device, such as running a command,
    pasting a code into it, or comparing two codes;
  - each wait for the page, timed;
  - passkey prompts;
  - every point of **confusion** and every **dead end**, with a screenshot after each step.
- **The screenshots.** 140 are in `shots/`, named `<flow>-<device>-<step>-<what was done>.png`, scaled to 720 px and
  cut to 128 colours. Waits under 0.2 s that ended well are left out, since they show the same screen as the step
  before them. `walk-log.txt` is the run's own log.
- **To rerun it,** build as CI's `web-workday` job does, then run this from `services/web`, with `FARCOOLER_*` unset
  except `FARCOOLER_CHANNEL=canary`:
  `node ../../reports/ov-1923/src/flows-part.mjs --shots OUT --workday-runner … --workday-cli …`, then
  `python3 -I ../../reports/ov-1923/src/pick-shots.py OUT ../../reports/ov-1923`.
  The run ends with 5 "page error … refusable" lines. They come from the harness's init script on `about:blank`,
  which the walk opens to close the other devices' tabs during the sleep walk, and are not the product's.

**Not reached, and why:**

- **A reply from the orchestrator.** The fixture's agents are stubs, and the runner refuses to send to them
  (`not_running`: "The orchestrator isn't running in this pane."). The flow was walked up to Send and Retry. What
  happens on the other devices (F3) doesn't depend on a reply.
- **A real day away.** A session key lasts 7 days on the runner ("expires in 6 days" in the device sheet), and
  sleeping a machine for a day isn't possible here. "A day away" closed the tab, which also ends its SharedWorker and
  connection, and opened it again. The walk also marked this browser's copy of the key as expired, but that cost no
  passkey prompt, since the runner still accepts the key. What is beyond 7 days is ov-1899's walk.
- **Making a ticket from the UI.** There is no way to (F2). The walk made tickets at the runner's CLI.
- **One unreproduced hang.** In one of the six runs, a tap on Review Changes on the tablet stalled the page for
  10 minutes. It didn't happen in the next three runs. Watch for it, but no ticket is proposed.

## Flows ranked by friction

Friction counts dead ends first, then off-device steps, then taps. Each line in the table is one walk.

| Rank | Flow | Device | Taps | Typed / keys | Off-device | Longest wait | Passkey prompts | Dead ends | Confusions |
|---|---|---|---|---|---|---|---|---|---|
| 1 | Review a change | laptop | 9 | 1 / 0 | 0 | 0.8 s | 0 | 2 | 0 |
|   |  | tablet | 9 | 1 / 0 | 0 | under 0.1 s | 0 | 2 | 0 |
|   |  | phone | 8 | 1 / 1 | 0 | 0.1 s | 0 | 2 | 0 |
| 2 | Follow a ticket from start to landing | laptop (start an agent) | 11 | 1 / 0 | 0 | 0.2 s | 0 | 1 | 3 |
|   |  | tablet (read its progress) | 5 | 0 / 0 | 0 | under 0.1 s | 0 | 2 | 1 |
|   |  | phone (watch it land) | 2 | 0 / 0 | 0 | 0.8 s | 0 | 0 | 0 |
| 3 | Talk to the orchestrator | laptop (started it) | 4 | 1 / 0 | 0 | 30 s, no reply | 0 | 2 | 0 |
|   |  | phone | 3 | 1 / 0 | 0 | 30 s, no reply | 0 | 3 | 0 |
|   |  | tablet | 4 | 1 / 0 | 0 | 30 s, no reply | 0 | 3 | 0 |
| 4 | Add a runner | laptop | 5 | 0 / 0 | 2 | 1.8 s | 1 | 1 (lands on a dead terminal) | 1 |
|   |  | phone | 6 | 0 / 0 | 2 | 1.8 s | 1 | 1 (the same) | 0 |
| 5 | Add a browser | phone (the new one) | 10 | 0 / 0 | 2 | 0.2 s | 3 | 0 | 1 |
|   |  | laptop (approving it) | 5 | 1 / 0 | 1 | 0.0 s | 1 | 0 | 2 |
| 6 | Sign in and connect | laptop (first device, new runner) | 7 | 0 / 0 | 2 | 2.3 s | 3 | 0 | 1 |
|   |  | tablet (synced passkey) | 3 | 0 / 0 | 0 | 0.2 s | 2 | 0 | 0 |
| 7 | Come back after a day away (tab closed and reopened) | phone · tablet · laptop | 1 each | 0 | 0 | under 1 s | 0 | 2 (phone, laptop: the dead terminal again) | 1 (tablet: the old viewer page) |
| 8 | Come back after sleep (offline 20 s, connection dropped, a question asked meanwhile) | phone · tablet · laptop | 1 each | 0 | 0 | 0.3 s | 0 | 0 | 0 |
| 9 | See what needs me and answer it | phone · tablet · laptop | 3 each | 0 | 0 | under 0.1 s | 0 | 0 | 1 (the Board disagrees) |

Passkey prompts are the steps that ask for one: Make Passkey, Register, Use Passkey, Connect and Approve. Dead ends
and confusions in this table are the ones the findings below stand by. The walk's raw notes, in `flows.json`,
include one or two that come from the fixture, such as the 30 s waits for a reply.

### F1. Review a change: no path from "ready for review" to the diff, and nothing to do with it there

Walked from the Board's ticket in review (wo-3), on all three devices.

1. Needs you lists "Ready for review: Landings page shows th…" ([phone](shots/see-what-needs-me-and-answer-it-phone-03-open-run-the-deployment-checks.png)).
   The ticket's own page shows a "Ready for review" card with no action, and tabs Activity, Terminal and Brief. There
   is **no Changes tab** ([phone](shots/review-a-change-phone-02-the-ticket-in-review.png),
   [laptop](shots/review-a-change-laptop-02-the-ticket-in-review.png)). **Dead end.**
2. The only way to the diff is Search, typing "New Terminal", then choosing Repository and then Worktree (the owner
   has to know which checkout holds the ticket's work). Review Changes is in the dialog's title row
   ([laptop](shots/review-a-change-laptop-07-worktree-review-checkout.png)). That is 6 taps and a typed search beyond
   the ticket.
3. On the phone, a ticket's header has Back and ⋯ but no Search (the magnifier is only on the top-level screens), so
   the walk used the keyboard; a person would go Back first, one more tap. Review
   Changes opens a second modal on top of New Terminal, which sits on top of the orchestrator's old terminal page. The
   modal has a 2 px black border and, while the diff loads, only a Done
   ([phone](shots/review-a-change-phone-08-review-changes.png)). The tab bar lights **Home**, though the owner came from
   the Board.
4. The diff is a file select and a `pre` ([laptop](shots/review-a-change-laptop-09-wait-the-diff.png)). It has **no
   Approve, Request changes, comment or Land**. The owner reads it, then has to go back to Needs you to say anything.
   **Dead end.**
5. Closing it takes two Dones (the diff's and New Terminal's).

### F2. Follow a ticket from start to landing: the work starts away from the ticket

- **Laptop (start an agent on wo-2, "Fix flaky reconnect after sleep")**, 11 taps:
  1. The Board has **no New ticket** ([shot](shots/follow-a-ticket-from-start-to-landing-laptop-01-board-in-the-sidebar.png)).
     The orchestrator's "Write a ticket from an idea" is the only way in the UI, and it needs a running orchestrator.
  2. The ticket's Terminal tab: "No agent is working on this ticket, so it has no terminal.", in bold, in a grey card,
     with **no Start agent** ([shot](shots/follow-a-ticket-from-start-to-landing-laptop-04-terminal-tab.png)).
     **Dead end.**
  3. Search, then New Terminal. The dialog asks for a Repository, a Worktree and a Terminal Type, not the ticket. It
     doesn't preselect the checkout of the ticket the owner came from
     ([shot](shots/follow-a-ticket-from-start-to-landing-laptop-09-worktree-review-checkout.png); ov-1918 P27).
  4. Start Terminal opens the agent's terminal. Back on the ticket, its page **doesn't mention the agent**: Activity
     shows only "Created" and "Moved" ([shot](shots/follow-a-ticket-from-start-to-landing-laptop-14-back-to-the-ticket.png)).
     Nothing tells the owner the two are linked.
- **Tablet (read the ticket in review)**, 5 taps. The orchestrator pane, opened earlier, still covers the right half
  of the Board at 820 px, with the ticket's title under it. The tap lands on the pane, and the owner has to close it
  with × first ([shot](shots/follow-a-ticket-from-start-to-landing-tablet-02-the-ticket-in-review.png)). The ticket has
  no Changes tab (as in F1).
- **Phone (watch it land)**, 2 taps, the best part of this flow. Landings is in the tab bar. The gate appeared within
  0.8 s of the runner opening it, and moved from Tests to CI live
  ([shot](shots/follow-a-ticket-from-start-to-landing-phone-05-wait-the-landing-to-move-to-ci.png)). But the row is
  titled **"Landing"** and doesn't name its ticket, and opening it adds nothing
  ([open](shots/follow-a-ticket-from-start-to-landing-phone-04-landing-open.png); ov-1918 P22, **Dup**).

### F3. Talk to the orchestrator: one device holds it, and the others can't take it

- **Laptop:** the Board, then Start Orchestrator in the pane, then a typed message and Send. 3 taps and the message
  ([shot](shots/talk-to-the-orchestrator-laptop-07-wait-a-reply.png)). The fixture's stub agent can't reply (see Not
  reached), so the walk stops here.
- **Phone and tablet:** Home on the phone, or the rail's orchestrator icon on the tablet. The pane draws the first-run
  welcome ("I'm the orchestrator for this workspace…", three suggestions), as if no orchestrator were running. After
  Send, the message **stays in the composer** with "Another client is writing to this terminal." in red, and the only
  action is **Retry**, which fails the same way
  ([phone](shots/talk-to-the-orchestrator-phone-06-retry.png), [tablet](shots/talk-to-the-orchestrator-tablet-07-retry.png)).
  There is no Take Over and no "Talk from here". The owner has to go back to the laptop. **Dead end on two devices
  out of three.**
- On the phone, once the orchestrator runs, Home goes back to the **old terminal page**: "orchestrator Running",
  Rename, Close Terminal, a disabled Restart Orchestrator, then Chat / Raw Terminal and "Viewer · Another client is
  writing to this terminal." ([phone](shots/add-a-runner-phone-02-the-runner-sheet.png); ov-1918 P9, **Dup**).
  The old page has a Take Over, and the Glacier pane doesn't.

### F4. Add a runner: it works, then lands on a dead terminal

- **Laptop**, 5 taps and 2 off-device steps: the runner at the sidebar's foot, then Add a New Runner
  ([sheet](shots/add-a-runner-laptop-01-the-runner-at-the-sidebar-s-foot.png)). The page offers Copy Command. At
  build-box's terminal the owner pastes and runs `farcooler-canary join …` and answers yes. Then they compare the
  code and tap They Match. **Then "Connect to build-box", one more tap and passkey prompt**
  ([shot](shots/add-a-runner-laptop-12-connect-to-build-box-passkey-touch.png)).
- **The first screen after it is a black terminal** with "This workspace is no longer on the runner.", **under a
  workspace named `01a28f04-3c4b-7b61-96ca-…`**. The Agents list is empty
  ([laptop](shots/add-a-runner-laptop-14-first-screen-at-work.png)). The page seems to carry the old runner's terminal
  address over to the new runner. The owner has to find the Board by hand. **Dead end.**
- **Phone**, 6 taps and 2 off-device steps: More, the runner, then build-box's Set Up under "Not in This Browser"
  ([sheet](shots/add-a-runner-phone-02-the-runner-sheet.png)). The phone then lands on the same black dead terminal
  ([phone](shots/add-a-runner-phone-15-first-screen-at-work.png)).
- **Confusion:** the Add a New Runner page says "Already in your account: build-box, studio. Don't add them again."
  ([shot](shots/add-a-runner-laptop-05-copy-command-the-command.png)), yet its command added build-box anyway. The
  terminal said "build-box was already in your account, so nothing was added twice." The warning and the result
  disagree. (build-box is listed because the stub relay's account already holds a runner by that name, and so the
  walk was the "set up a runner the account lists" path.)

### F5. Add a browser: a new phone, approved from the laptop

- **Phone**, 10 taps, 2 off-device steps and 3 passkey prompts:
  1. **Confusion:** a phone that has never had a passkey opens on "Reconnect with your passkey", with **Use
     Passkey** as the filled button. Make a New Passkey is the second button
     ([shot](shots/add-a-browser-phone-01-open-the-app.png)).
  2. Then Make Passkey, Register This Browser, studio's Open in This Browser, and Show QR Code.
  3. The approval screen is long on a phone ([shot](shots/add-a-browser-phone-14-copy-code-the-offer.png)). It has a
     QR code, the passkey fingerprint, four numbered steps, Select It and Copy, and "Approve from the runner CLI"
     folded at the foot.
  4. Then They Match, and **"Connect to studio" again** (as in F4).
- **Laptop**, 5 taps, 1 pasted code and 1 passkey prompt. The phone says "select Devices". On the laptop, Devices is a
  bare word inside the runner's sheet at the sidebar's foot: it isn't in Settings and has no item of its own. The
  sheet then asks for Check Code, then Approve ([shot](shots/add-a-browser-laptop-07-approve-passkey-touch.png)).
  Its 6-letter code is drawn below the fold of the sheet
  ([shot](shots/add-a-browser-laptop-09-the-laptop-once-the-phone-is-in.png)).
- **Confusion:** once the phone is in, the laptop's sheet still says "Check that the new device shows this code…".
  Nothing says the phone was added. Its Session Keys list has **two rows both called "Chrome on Linux"** (the laptop
  and the tablet), so the owner can't tell which to revoke
  ([shot](shots/add-a-browser-laptop-09-the-laptop-once-the-phone-is-in.png)).

### F6. Sign in and connect

- **Laptop, the first device on a new runner**: 7 taps, 2 off-device steps (run `farcooler join`, compare the code)
  and 3 passkey prompts.
  1. Then Make Passkey and Register This Browser.
  2. Then the runner list, whose filled button is "Open in This Browser" for build-box, last heard from 3 days ago.
     The owner's action, **Add a New Runner, is the grey one** below
     ([shot](shots/sign-in-and-connect-laptop-05-register-this-browser-passkey-touch.png)). (The stub relay's account
     already lists build-box. An account with no runners would show only Add a New Runner.)
  3. Then Copy Command, `farcooler join` at studio's terminal, and They Match.
  4. Then **"studio is in your account and opens here", with Connect to studio**: a second passkey prompt to finish
     what They Match just did ([shot](shots/sign-in-and-connect-laptop-14-they-match.png)). The page says
     "You won't need to do the earlier steps again", but it asks for one more.
- **Tablet with the laptop's passkey synced**: 3 taps (Use Passkey, then Connect) and 2 passkey prompts. The
  extra Connect is the only friction ([shot](shots/sign-in-and-connect-tablet-03-use-passkey-passkey-touch.png)).

### F7. Come back after a day away

- 1 tap on each device, no passkey prompt, and the page is back in under a second. It shows "Finding the runner…"
  first ([phone](shots/come-back-after-a-day-away-phone-01-open-the-app-again.png)).
- **But a device last on build-box reopens on the same dead terminal as F4**, on the phone and the laptop
  ([laptop](shots/come-back-after-a-day-away-laptop-02-back-at-work.png)). The owner's first screen of the day is that
  error. The tablet, last on the orchestrator, reopened on its **old terminal page as viewer**, with Take Over and "No
  messages yet. Send one below." ([tablet](shots/come-back-after-a-day-away-tablet-02-back-at-work.png)). That is not
  the pane it left.
- None of the three opened on Needs you or the Board, though Needs you counted 4 on each.

### F8. Come back after sleep

Each device in turn had its network cut for 20 s and its runner connections dropped, while a new question was asked.

- Back online, it reconnected in **0.3 s with no tap and no passkey**. The runner line went Reconnecting, then
  Connected, then Connected directly.
- The Needs you count took the new question within 0.1 s.
- While asleep, the phone showed a spinner in the header and "Couldn't update this conversation. Trying again…"
  ([phone asleep](shots/come-back-after-sleep-phone-00-asleep.png)). That is quiet and right.

### F9. See what needs me and answer it

- 3 taps on every device: Needs you, the item, then the answer
  ([phone](shots/see-what-needs-me-and-answer-it-phone-03-open-run-the-deployment-checks.png)).
- The other two devices' counts dropped within a second each time (4 → 3 → 2 → 1 on all three).
- **Confusion:** the Board's Needs you group still lists the questions already answered. On the tablet it shows 4
  while the badge says 1 ([tablet](shots/follow-a-ticket-from-start-to-landing-tablet-02-the-ticket-in-review.png)).
  ov-1918's P6 is the same count mismatch seen from one device. This adds that it persists after answering, on every
  device.

## Proposed tickets, for the manager to file

Each is about one review, and they are listed in the order to file them. Acceptance runs on the built client
against the workday runner, as this walk does, and the walk in `src/flows-part.mjs` can hold each one.

1. **Glacier: review a ticket's change from the ticket** (F1). A ticket with commits on its checkout has a
   **Changes** tab that shows the diff (files, then hunks) and offers **Approve** and **Request changes**. Request
   changes sends a note to the ticket's agent. Needs you's "Ready for review" item opens that tab.
   *Acceptance:* from Needs you, a ticket in review's diff is reached in 2 taps and approved in 1 more, at 390, 820
   and 1280. Nothing stacks a modal on a modal. New Terminal's Review Changes is gone, or points here.
2. **Glacier: start an agent from the ticket, and show it there** (F2). The Terminal tab with no agent offers
   **Start agent**, which picks the agent type and uses the ticket's worktree. If there isn't one, it makes one
   named for the ticket. The agent is recorded on the ticket and shows on its head and in Activity. New Terminal
   opened from a ticket preselects its checkout (ov-1918 P27).
   *Acceptance:* from a ticket with no agent to its running terminal in 2 taps. The ticket shows the agent. The Board
   row's glyph moves to In progress.
3. **Glacier: talk to the orchestrator from any device** (F3). Sending from a device that isn't the writer either
   takes the lease (the message goes, and the other device turns viewer with its draft kept, as `nativeTakeover`
   already does), or offers **Take over here** next to the message. Retry alone is never the only action. The phone's
   Home stays the Glacier pane once the orchestrator runs (ov-1918 P9).
   *Acceptance:* laptop starts it, phone sends, and the message reaches the orchestrator with 1 extra tap at most.
   The laptop shows it as viewer. Walked at 390 and 820.
4. **Glacier: land on the Board after adding or switching a runner** (F4, F7). After They Match, Connect, or a switch,
   the page goes to the new runner's Board, never to a terminal or workspace address from another runner. A
   workspace without a label is named for its repository, not its UUID. A route naming a terminal the runner doesn't
   have goes to the Board, with a quiet "That terminal is gone".
   *Acceptance:* the add-a-runner walk on phone and laptop lands on build-box's Board, and so does reopening the tab
   the next day. No screenshot shows a UUID.
5. **Sign-in: one passkey prompt fewer after They Match** (F4, F5, F6). After They Match (on the new browser, or
   after `farcooler join`), connect straight away with the session key just enrolled, without the "… opens here /
   Connect to …" screen and its second prompt. A new account's runner list makes **Add a New Runner** the filled
   action when no listed runner has been heard from today.
   *Acceptance:* the laptop's first sign-in is 6 taps and 2 passkey prompts, the tablet's is 2 taps and 1 prompt,
   and adding a runner is 4 taps.
   *Done in ov-2036:* `src/flows-part.mjs --only sign-in` walks the three and checks the counts: 6 taps and 2 prompts,
   2 and 1, 4 and 1. A browser approved from another device (F5) loses the screen and its tap, but still has 2 prompts
   after Register.
6. **Devices: approving a new browser from one that's in** (F5). Devices gets its own row in Settings and a palette
   command, "Add a device", and the phone's approval screen names where to find it. A browser with no passkey here
   opens on Make a Passkey, with "Use a passkey from another device" as the second choice; a browser can't know
   whether a synced passkey exists, so word it that way. After approval the approving sheet says "phone was added"
   and lists it. Session keys name the device by the label given at approval, or by browser and OS plus "this
   browser", "added today" and so on, so no two rows read the same.
   *Acceptance:* a phone added from the laptop takes 8 taps on the phone. The laptop reaches Devices in 1 tap from
   Settings. Its list shows the phone by name once approved.
7. **Glacier: the tablet's overlay pane gets out of the way** (F2). At 768 to 1099, where the pane is an overlay,
   going to another screen or tapping outside it closes it, and the screen under it takes the tap. This belongs with
   ov-1910's tablet widths.
   *Acceptance:* on the tablet, with the orchestrator open, tapping Board and then a ticket opens the ticket.
8. **Glacier: the Board's Needs you group matches the count** (F9). Answering a question takes its ticket out of
   the Board's Needs you group on every device, live. This extends ov-1918 proposal 3, so fold it in there if that
   isn't filed yet.
   *Acceptance:* after each answer, the Board's group count equals the badge on all three devices.
9. **Add a New Runner: the warning and the command agree** (F4). If the page warns "Already in your account: …
   Don't add them again", then its command, run on one of those, says so in the terminal before changing anything.
   Otherwise the page's warning should say what really happens: it only lets this browser in.
   *Acceptance:* `farcooler join` on a listed runner prints one line that matches the page. The join walk covers it.

**Dup, not refiled:** the landing row without its ticket (ov-1918 P22, its proposal 8), and the old terminal layout on
the phone's Home (ov-1918 P9, its proposal 4).

**What to walk next week:** these flows again on the same commands, against ticket 1's Changes tab and ticket 3's
lease once they land. Add a reply from a real orchestrator, which needs a fixture agent the runner counts as running.

## Files

- `README.md`: this report.
- `shots/`: 140 screenshots, one for each step of each walk.
- `flows.json`: every step, with its kind, time, result, shot and what was on screen (headings, visible actions,
  status line), plus each walk's notes.
- `totals.json`: each walk's counts, as in the table above.
- `walk-log.txt`: the final run's log.
- `src/flows-part.mjs`: the walk. `src/pick-shots.py`: the shot selection and totals.
