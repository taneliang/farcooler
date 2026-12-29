# ov-2107: product review, Dec 28. Is the direction right, and what's next?

The fifth product review, after [ov-2055](../ov-2055/report.md) (Dec 24). It was due on Monday, Dec 28 and ran on Dec 29, once Claude's
week had reset. The board was read on Dec 29 from 04:06 PST, git at main `9e50751ed`. Times are PST unless they say Japan.

## Short version

- **The direction is right.** In four days the app went from "App works" to system bars, lists, sheets and conversation on every main
  screen. It has photos, workspaces, the Plan and a key of its own, and 8 TestFlight builds went out. 104 tickets closed, 38 of them for the app.
- **We don't know whether it now looks native to the owner.** Their last word on the look, "still doesn't look native", was on build 7899.4.6
  (Dec 24). Seven builds have gone out since, and no note on the board has their view of them. Ask before drawing anything again.
- **The app opens on a list that is mostly noise.** Needs you holds 17 items on this runner. 16 are cards from Verdela and
  lovubot that last moved in October and November. The other is an Overnight ticket that an agent is reviewing, not the owner.
- **What's next: a phone the owner can rely on all day.** A list they can trust, pictures they can see, devices they can remove, and an app that
  opens with something on it. There are eight app tickets below, each about one review in size.
- **Spend about 90% of this week's Claude limit by Jan 3, 4 PM (Jan 4, 9 AM in Japan), at three slots, not five.** Work counts half until then. The week itself
  runs to Jan 5, about 4 AM (9 PM in Japan). Between the two, start no builds, and expect that the orchestrator may not answer. Then two slots.

## What happened to ov-2055's recommendations

| ov-2055 | Now |
|---|---|
| 1. App faults reach the runner | **Done** (ov-2103) |
| 2. The app looks native | **Done in code** (ov-2089 to ov-2095, ov-2109). The Simulator pictures haven't been read (ov-2086), and the owner hasn't judged it |
| 3. Walk the owner's day in the app | **Done** (ov-2104). Seven of its nine tickets landed. The other two wait for Jan 6 |
| 4. Notices reach the relay only sealed | **Done** (ov-2105) |
| 5. The update server is ready | **Done and live** (ov-2106, Dec 26, with the owner's yes). No update has been sent: there is no signing key yet (question 3) |
| Questions 1 to 3 | All answered (a). The owner later dropped the one-build-a-day limit and accepted known bugs, as long as the key things work |
| Close behind: ov-1686, ov-2100, switching workspace | All done. ov-2100 was the test, not a lost message |
| Runs resume after a limit (ov-2052), untested then | **Proven.** Three runs stopped at the limit on Dec 27 and went on by themselves on Dec 29 at 04:01 |
| Update the runner once or twice a day | Kept: six updates in three days |
| Rewrite the themes' Next lines | Done on Dec 23. **All six are stale again** |
| Compare review rounds, before and after ov-2054 | Not on the board. I made a rough count: see Fast iteration |
| Measure main's CI time | **Not found on the board, for the third review running** |

## What the owner has said since Dec 24

- On the look: "I actually just want it to look native on all the platforms", then on build 7899.4.6 "still doesn't look native. But yes good progress".
- On notifications: "super generic". The cause was a key older than the feature (ov-2160). ov-2167 then gave the phone a new key. No note says whether the text is better now.
- On quality: "make sure that things are generally moving in the right direction and key functionality doesn't break but otherwise I can tolerate
  instability and bugs".
- On keys: phones use a key made on the device, with no repeated passkey (ov-2167). An unused browser key lasts 3 days (ov-2144).
- On pace: "Just use up my entire limit", and "try to be efficient". They are short of time and want steps automated.

## Per theme

### 1. Native apps
- **Moving.** Every main screen is one React Native screen with each system's own parts. The app opens on Needs you, reconnects at once, takes
  photos and files, and switches workspace.
- **Missing.**
  - The owner's verdict on the look (question 2), and a reading of the pictures (ticket 2).
  - Pictures in a conversation. The web draws them. The app shows a file's name and size (ticket 3).
  - A way to see and remove devices (ticket 4). A new-key notice arrives on the phone, but the phone can't act on it.
  - Anything on screen before the runner answers. I found nothing in the app that keeps a list between launches (ticket 5).
  - Finding a ticket. The web has a search, the app has none (ticket 6).
- **Stop.** No further redesign until ticket 2 and question 2 are answered. Don't add the message bar above the tabs that ov-2088 drew:
  the orchestrator has a tab of its own.

### 2. Work from any device
- **Moving.** The day's work holds up in the app (ov-2104), and what ov-2104 ranked as must-have is on main.
- **Missing.** Proof on the phone itself: waking after an hour, mobile data, folding in the middle of a message. ov-2104 lists five such checks, and only the
  owner can do them. Ask for one at a time, never the list.
- **Stop.** Don't start another flows review this week. The next is worth it after Jan 6, on the phone and the Pixel together. ov-2118 (add a runner without Safari) can
  wait for Jan 6, since it also needs a computer.

### 3. Orchestrator runs the engine
- **Moving.** An answer in Needs you now runs the engine's action (ov-2171). A landing failure names its step, and a merge conflict sends back only its own ticket.
- **Missing.** Needs you still lists a ticket as "Ready for review" while the engine's own agents review it (ticket 1).
- **Stop.** Don't ask the owner to accept a ticket that is about to be rebased. They accepted ov-2167 four times, and ov-2144 three times. Hold what
  conflicts with it, so that their yes is the last step. ov-1713 can finish, but leave ov-1714 (move a workspace) alone.

### 4. Engineering health
- **Moving.** Agents can't read the owner's sign-ins on Linux (ov-2140). 19 security tickets closed.
- **Missing.**
  - ov-2143 (High): a reviewer can be shown a different change from the one that lands. In build.
  - ov-2165: a step can still write places that later run as the owner. In review.
  - ov-2141 (Critical, open since Dec 17): 21 release secrets that any branch's workflow can read. Only the owner can move them, on Jan 6 in Japan.
    It doesn't cover the ruleset on `main` (no force-push, no deletion, workflow changes only by the owner). The owner can add that [from a phone now](../ov-1953/tickets.md).
- **Stop.** No new hardening beyond ov-2143 and ov-2165 this week, unless it is High. ov-2155 is Low and needs the owner. ov-2161 is for a Mac runner nobody uses now.

### 5. Fast iteration
- **Moving.** From first start to done, the median is 2.9 hours, against 3.7 last time. 19 of 103 took an hour or less, which is the goal.
  57 of the 96 tickets started since had no review findings. The mean is 0.8 rounds, against 1.3 before ov-2054, though the two are counted differently.
- **Missing.** Fewer repairs on main. **15 of the 104 tickets fixed a red main, 10 of them in the app,** whose device checks and most tests run only after
  landing. Each costs a build and its reviews, which will hurt more at half the limit (ticket 9).
- **Stop.** Long tickets. ov-2162, ov-2144, ov-2140 and ov-2167 took 36 to 64 hours each, holds included, and ov-2140 took about 14 rounds. Split such a ticket after the third round,
  as the engine already asks.

### 6. Less code
- **Moving.** Backwards. The week to Dec 28 added **47,320 lines net, the most of the last three weeks** (36,728 and 22,627 before).
  By my count of the code since Dec 23, about half is tests, and the app and the daemon are most of the rest.
- **Missing.** The audit that ov-2055 asked for once the Plan was ported (ov-2074, now done). It is a good first ticket after Jan 4: it needs reading, not many reviews.
- **Stop.** Don't keep an old security guard beside the one that replaces it. ov-2143's acceptance already says so. Hold it to that.

### Paused themes
Four are left (Team mode, Teams and accounts, Marketing, Agents report back), with 15 open cards. Leave them until the owner is back.

## The 5 most valuable next tickets

Ranked. Left out because they are already running or in To Do: ov-2143, ov-2165, ov-2199, ov-1713 and ov-2203. "No device proof needed to land" belongs on every app ticket here.

### 1. New. Needs you: a ticket the engine's agents are reviewing isn't on the list
- **Theme:** Orchestrator runs the engine
- **Intent:** The app opens on this list and its badge counts it. Any ticket in In Review is on it as "Ready for review", also while the engine's own
  reviewers work (`crates/daemon/src/needs_you.rs`, `task_signal`). ov-2165 was there on Dec 29 with nothing for the owner to do.
- **Acceptance:**
  - A ticket whose run is in an agent's review, a check or a landing isn't on Needs you, isn't counted, and sends no notification.
  - A run that waits for a person still is, with its answers. So is a card in In Review with no run.
  - The Board's Needs you group and the app's badge agree with the list. A test covers each case.
- **Note:** The runner makes the list, so this needs a runner update and no new app build. The 16 old cards are question 1, not code.

### 2. Existing: ov-2086. Read the pictures of the new look and fix what isn't native
- **Theme:** Native apps
- **Intent:** The owner's clearest request, and nobody has looked at the finished result on iOS. The manager started the picture run on Dec 29 (52516816893).
- **Acceptance:** Replace the card's first line, which names the old design, with:
  - Every main screen on iPhone Duo folded and open, and on an ordinary iPhone, light and dark, is set beside the same kind of screen in an Apple app. The report ranks what still differs.
  - The three worst are fixed here, if they fit one review. The rest are drafted as tickets.
  - The turn check's live log passes at all three sizes.
- **Order:** As soon as the run has its pictures. The owner's answer to question 2 goes first in the ranking.

### 3. New. Native: pictures show in the conversation
- **Theme:** Native apps
- **Intent:** Agents send screenshots, and the owner sends photos. In the app each is a line with a name and size (`FileLines` in
  `services/native/src/screens/thread-parts.tsx`), so seeing one means Safari. The web has drawn them since ov-1895.
- **Acceptance:**
  - A picture in the orchestrator's thread and in a ticket's Activity is drawn in its row. A tap opens it full screen, with zoom and a way back.
  - The runner decides what is a picture and what is drawn unasked, as on the web. No address in a message is ever loaded.
  - It is read only near the screen. The list keeps its place as it arrives, and one that can't be read says so, with Retry.
  - A photo waiting to be sent shows as a small picture. The security review passes.
- **Split:** The waiting photo goes to its own ticket if this is more than one review.

### 4. Existing: the first half of ov-2119, now instead of Jan 6. Native: see and remove devices
- **Theme:** Native apps
- **Intent:** Since ov-2167 a phone's key has no end date, so removing it is the only way to end a lost phone's access from another device. A "new key"
  notice reaches the phone, but the app has no Devices screen and sends the owner elsewhere (`services/native/src/notices/shown.ts`).
- **Acceptance:**
  - Account lists the devices and browsers that can reach the runner, as the web does: name, kind and last use. This phone is marked.
  - Revoke asks once, says what stops working, and the row goes only when the runner has done it.
  - A tap on a new-key notice opens this screen on that key.
  - The security review passes.
- **Left for Jan 6:** letting a new device in, which needs a second device at hand.

### 5. New. Native: the app opens with the last list, marked as old
- **Theme:** Native apps
- **Intent:** iOS often ends an app in the background. The next open then shows a spinner until the phone has reached the runner, which is slow on mobile data.
- **Acceptance:**
  - The report first gives the time from opening the app to a list, with the test runner and a slowed network. If it is under a second on both, stop there and say so.
  - Needs you, Home and the Board draw their last rows at once, with the line that says when they were read. They become current with no jump.
  - Nothing can be answered from an old row until the runner is connected. The button says why.
  - What is kept is encrypted by the system while the phone is locked, stays out of backups, and goes at Sign Out and when the runner is removed. The security review passes.

## More app tickets to file this week

With 1 to 5, these make eight the owner would notice on the phone. Each is about one review.

### 6. New. Native: find a ticket
- **Intent:** The Board is the only way to a ticket, and Done has over 1,800. The matching is already shared code (`services/glacier-core/src/select/search.ts`).
- **Acceptance:**
  - The Board's header has the system's own search field on iOS and Android. A key ("2167" or "ov-2167") puts that ticket first, and words find titles.
  - Results show as you type, closed tickets included. Opening one and coming back keeps the words and the place.
  - No result says so in a sentence. The web's search is unchanged.

### 7. New. Native: an unfinished message survives the app closing
- **Intent:** What is typed is held in memory, so a long message is lost if iOS ends the app while the owner looks something up. The web keeps the words through a reload.
- **Acceptance:**
  - Words typed to the orchestrator, on a ticket or as a reply are there after the app is ended and opened again, per workspace and ticket.
  - They go once sent, and at Sign Out. A message that was being sent isn't sent twice.
  - Waiting files aren't kept, and the box says which were dropped. The words are encrypted while the phone is locked.

### 8. New. Native: the app's icon shows how many things need you
- **Intent:** The number is inside the app only. The icon has no badge.
- **Acceptance:**
  - The icon has Needs you's count, set by the notification as it arrives and corrected whenever the app reads the list. Nothing waiting means no badge.
  - The relay learns no number: the count is read from the sealed notice on the phone.
  - It needs no new permission prompt. If the phone's present permission doesn't cover badges, stop and say so.
  - The report names when the number can be old, such as after an answer on another device.
- **Order:** After ticket 1 and question 1. Until then the badge would say 17.

### 9. Not for the phone, but before Jan 4. Landing check: an app change runs the app's own tests
- **Theme:** Fast iteration
- **Intent:** Only two of the app's test files run before landing (`docs/landing-check.md`). ov-2166 was a red main that a plain Node test would have stopped.
- **Acceptance:**
  - A change to the app, the shared core or the workflow files those tests read runs the app's Linux tests and type check at landing.
  - The added time is measured, at most two minutes, beside the builds. What doesn't fit stays in Native, by name.
  - Replayed on the ten app repairs since Dec 23, the report says which it would have caught.

## The plan around Jan 4

**Two dates, not one.**
- **Jan 3, 4 PM (Jan 4, 9 AM in Japan): work counts in full again.** Until then it [counts half as much](https://support.claude.com/en/articles/19096155-holiday-2026-usage-promotion)
  toward the weekly and five-hour limits. The limit itself never grew.
- **Jan 5, about 4 AM (9 PM in Japan): the week resets.** This is inferred: the last reset was Dec 29 at 4 AM, and weeks are seven days. Check the date `/usage` shows.

**What is already spent on Jan 3** most likely stays as it is: 60% stays 60%, and new work fills the bar twice as fast. Anthropic says this about the start of the offer and
nothing about its end. In the worse case the bar is rescaled, and anything over 50% is then over the limit. The plan below allows for both.

**The choice: spend it, don't save it.** The same work costs double after Jan 3, 4 PM, and the owner said "Just use up my entire limit". Stopping at 50% to be safe in the worse case
would give up about 40 points of half-price work to protect 36 hours. So aim for **90% on Jan 3 at 4 PM**, and keep 10 points for the orchestrator and one review.

**That is three slots, not five.** There are 132 hours from the reset to Jan 3, 4 PM, so 90% is 0.68 points an hour.

| Slots | Points an hour, at half count | By Jan 3, 4 PM |
|---|---|---|
| Three | 0.5 to 0.8 (two readings, Dec 25) | 66 to 106% |
| Five | 0.8 to 1.3, scaled from three. Dec 24 read 1.2, at four to five slots | All gone between Jan 1, 7 AM and Jan 3, 4 AM |

Read `/usage` at 4 AM each day, and keep to this line:

| 4 AM on | Dec 30 | Dec 31 | Jan 1 | Jan 2 | Jan 3 | Jan 3, 4 PM |
|---|---|---|---|---|---|---|
| Target | 16% | 33% | 49% | 65% | 82% | 90% |

- More than 5 points above the line: two slots until it is back. More than 5 below: four, or five if the load allows.
- **At 90%, whenever that is, start nothing more and hold what runs.** The rest is for the orchestrator.

| When | What |
|---|---|
| Dec 29 to 31 | Three slots. Five are running now, so start nothing new until two have finished. ov-2143 and ov-2165 first, since they take the most rounds. Then tickets 1, 3 and 4, and ticket 2 when its pictures are in |
| Jan 1 to Jan 3, 4 PM | Tickets 5 to 9. If the line is tight, 9 goes first, and 8, 7 and 6 wait for Jan 5, in that order. Start nothing after Jan 2 that needs a security review and more than one round. One good TestFlight build by Jan 3, since the owner keeps it through the gap |
| **Jan 3, 4 PM to Jan 5, 4 AM** | **No builds.** At full count two slots take 0.7 to 1.1 points an hour, so 10 points would last only 9 to 15 hours. They go to the orchestrator, with its check-ins further apart, and to the Jan 4 product review. Landings that need no agent go on |
| From Jan 5, 4 AM | **Two slots, on a fresh week.** At 0.7 to 1.1 points an hour the week lasts about four to six days, to between Jan 9 and 11. The next reset is Jan 12. If `/usage` is over 45% on Jan 8 at 4 AM, go to one slot. After that, accept a stop, as the owner chose |
| Jan 6 in Japan (from Jan 5, 7 AM) | Mostly owner work: the release secrets, the lasting update key, the Pixel. It falls after the reset. One of the two slots stays free for what it finds |

**If the worse case happens,** every Claude agent, the orchestrator too, stops for up to 36 hours: Jan 4, 9 AM to Jan 5, 9 PM in Japan. Then:
- The app still opens, shows the board and takes messages. **The orchestrator reads them only after the reset.** There is no second way to reach it: the owner chose to accept stops
  and not to pay for a second provider, and a restart would meet the same limit.
- Accept, Send back and Retry in Needs you still work, since the runner does them (ov-2171). An agent's step that follows waits.
- Stopped runs go on by themselves about a minute after the reset, as they did on Dec 29.
- The product review moves from Jan 4 to Jan 5, after the reset. The owner work on Jan 6 isn't affected.
- **Tell the owner before it starts,** by Jan 3 at noon (Jan 4, 5 AM in Japan): the times above, and that anything urgent should be sent before 9 AM.

The owner's own use of Claude very likely counts toward the same limit, so a full bar would stop that too. Say so in the same message.

After Jan 3, as the owner agreed, run fewer scheduled reviews. Suggested:
- Product: weekly, on Mondays, instead of twice a week. Skip Thursday, Dec 31, as this one ran late. Next: Monday, Jan 4,
  or Jan 5 after the reset if the limit is reached.
- Security: every two weeks. The security check on each ticket that touches keys, sign-in or the engine's guards stays.
- Flows, visual design and architecture: only after a large change, not by date.
- Sonnet for tickets with clear acceptance. Opus for unknown bugs, security and design.

## Questions for the owner

1. **May the orchestrator clear the 16 old Verdela and lovubot items from Needs you?** 13 are Verdela tickets left in review since October and November. At least one of
   them (ve-30) has landed. Two more are questions you have already answered (the icon, and whether the engine runs there). The last is lovubot's question about group chat.
   - (a) *Recommended.* Yes. Close those that landed, put the rest in their own backlogs, and send me one list. Nothing is deleted, and no code changes.
   - (b) Only the two I have answered.
   - (c) Leave them. I'm still using that list.
2. **Does the newest build (8023.11.4) look native to you now?** Every main screen has changed since you last said.
   - (a) Yes. Go on with what the app can do.
   - (b) Nearly. Send a screenshot of the worst screen to the orchestrator with the + beside the message box, and that is fixed first.
   - (c) No, it still feels wrong overall. Then we stop and compare it with one Apple app that you name.
3. **Skip the temporary key for app updates?** It takes about 30 minutes of typing in a codespace on your phone, plus a new build, and would be replaced on Jan 6.
   - (a) *Recommended.* Skip it, and make the lasting key on Jan 6. TestFlight is good enough until then: 8 builds in four days.
   - (b) Make it now. Small fixes would then reach the phone in about 15 minutes instead of waiting for a Mac.

**One thing to look at on your phone:** the next notification. Does it name the ticket or the question? If it only says "Something needs your attention.", tell the orchestrator.

## For the manager (no owner decision needed)

- File tickets 1, 3, 5, 6, 7, 8 and 9. Split ov-2119 and take its Jan 6 hold off the first half. Rewrite ov-2086's acceptance.
- Go from five slots to three now, to one on Jan 3 at 4 PM (for the product review only), and to two on Jan 5 at 4 AM. Put the daily usage line on ov-1.
- Most of the app tickets touch the same screens. Run at most two at once: 3 with 4, then 5 with 6, then 7 and 8.
- Rewrite the Next lines. Suggested:
  - Native apps: the owner's verdict on the look (ov-2086), then pictures, devices and opening with the last list.
  - Work from any device: the owner's five checks on the phone, one at a time. Next flows review after Jan 6.
  - Orchestrator runs the engine: Needs you lists only what needs a person (ticket 1).
  - Engineering health: ov-2143, ov-2165, then ov-2141 with the owner on Jan 6 in Japan.
  - Fast iteration: the app's own tests at landing (ticket 9).
  - Less code: the audit of the old frame and kits, first after Jan 4.
- `scripts/ci-job-table.py --runs 5` needs your GitHub login, so no agent can run it. Put the figure on ov-1 once, or drop it from these reviews.
- `reports/ov-2054/rounds.py` needs the database, which agents no longer see (ov-2140). Run it yourself if you want the exact comparison.
- The seven flaky-test cards (ov-2182 to ov-2185, ov-2189, ov-2190, ov-2195) are mostly about the engine's views. Look at them together, once ov-2165 has landed.

## Method and limits

- **Agents can no longer read the board's database** (ov-2140), so this review read the board through the runner's own command line, which agents are allowed to use for reads. Nothing was
  written to it. Owner quotes are as the manager recorded them.
- The 104 closed tickets are those marked done since Dec 23 16:47, without the 15 workflow approvals. App and security tickets are counted by their titles, "Native" and "Security".
- The 2.9 hours is from a ticket's first move to In progress to its last move to done, holds included, for the 103 that have both. The last review left out more cards, so compare the two loosely.
- Rounds are my own count of the commits with a review's findings on the ticket. That isn't `rounds.py`'s rule.
- Needs you's 17 items are the runner's list, by `needs-you --json`, which is the list the apps read. I didn't see the owner's screen.
- What the app lacks was read in the code at `9e50751ed`. I didn't run the app, and time to a first list wasn't measured, so ticket 5 starts by measuring.
- Usage figures are the manager's readings on ov-1: 68% on Dec 24 at 2:46 PM, 78% at 10:55 PM, 80% on Dec 25 at 2:27 AM, 86% at 9:52 AM. The three-slot rate rests on the last two
  intervals, hence the daily check. Rates after Jan 3, 4 PM are those doubled, not measured. How the offer counts is from Anthropic's help page, read on Dec 29.
- I didn't check GitHub, the live relay or a phone.
