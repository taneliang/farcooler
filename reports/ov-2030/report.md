# ov-2030: product review, Dec 20 (run Dec 22). Is the direction right, and what's next?

The third daily product review, after [ov-1922](../ov-1922/report.md) (Dec 18) and
[ov-1982](../ov-1982/report.md) (Dec 19). It was due Dec 20 and ran on Dec 22, because the Claude usage limit stopped
all agents in between. The board was read at Dec 22 08:13 PST, git at origin/main `4b246194d`.

## Short version

- **The direction is right, and the owner confirmed it.** On Dec 22 the owner answered all four of ov-1982's questions
  with its recommendation ("Yes all As"). The themes are re-ranked with Native apps first.
- **The biggest problem was lost time.** Six runs stopped at Claude's usage limit on Dec 19 from 10:45, and nothing
  moved until 04:00 on Dec 22: about 65 hours. The engine doesn't restart such runs when the limit lifts, and our
  workflow names no fallback model. The manager restarted them by hand, and their reviews started over.
- **Native apps can't yet be used by anyone, and the path for the owner's iPhone has no ticket.** iPhone passkey
  sign-in is item 7 of ov-1945's plan. In the code it still throws "Passkeys are not in the iOS spike". The planned
  first device was the Pixel, which the owner doesn't have at the computer until Jan 6.
- **Native's CI has never passed on main**, and nobody noticed until Dec 22, because check-ins read only CI and macOS.
- **The security review paid off.** ov-2026 found one High and four Medium problems before any real runner trusted
  the app. The High fix (ov-2044) is in review and holds the theme's other landings.
- **Review rounds are still the main delay when agents are running.** Reviews run one after another, so each one
  finds its problems only after the previous one's fixes.

## What happened to ov-1982's recommendations

| ov-1982 | Now |
|---|---|
| 1. Docked orchestrator and width bands, once, in React Native | ov-2025, in To Do. Held until ov-2044 lands. Replaces ov-1959, ov-1976 and ov-2038 |
| 2. Native security review | **Done** (ov-2026). Fixes filed as ov-2044 to ov-2050. ov-2022 has seven extra conditions |
| 3. Delete the engine cutover code | ov-2027, building since the owner's yes on Dec 22 |
| 4. Stale Next lines flagged, stale backlog closed | **Done** (ov-2028). 30 stale cards cancelled. The flag shows once the runner is updated |
| 5. Light design review, no retry past a re-scope | Code landed (ov-2029). The light review **isn't live**: ov-2051 waits for the owner |
| Q1. Re-rank the themes | Done. Lean tests, Direct connections, Web first and Linux dev box are closed |
| Q2. Park DOM polish | Done: 12 cards parked. ov-1928 (accessibility) stays open |
| Pull ov-1972 forward | Started Dec 22, then held for ov-2044 |
| Pull ov-1749 and ov-1718 (steering) forward | **Not done.** Both are still in backlog |
| Re-measure main CI after ov-2015 to ov-2017 | **Not found on the board** |
| File ov-1979's B6, B7 and B8 deletions | **Not found on the board** |

Since ov-1982 finished, nine working tickets closed: ov-1923, ov-1965, ov-1981, ov-1982, ov-2007, ov-2023, ov-2026,
ov-2028 and ov-2029. ov-1926's code is on main, but its card is still in review.

## Per theme

### 1. Native apps
- **Moving.** Android sign-in (ov-1965), the orchestrator pane (ov-1981), signed updates (ov-2007) and Needs you on
  the web through React Native (ov-2005) are all on main. ov-2044 is in review.
- **Missing.**
  - A first milestone the owner can hold. The theme counts ported screens, but no native screen has reached a remote
    runner, and no part of the app is proven on a phone.
  - iPhone passkey sign-in (ticket 2). The owner already has the Apple and Play accounts (Dec 17).
  - A speed limit for the next ports. Needs you still fits ov-1754's budget, but switching back to it now takes
    14.9 ms of CPU against a 16 ms limit, up from 11.1. ov-2025's acceptance has no performance line.
  - Tickets for the Board, Plan, Landings and ticket-page ports.
- **Stop.** Stop filing more screen ports until one phone reaches a real runner. Close ov-2031, which duplicates ov-2024.

### 2. Work from any device
- **Moving.** ov-1923 walked nine flows on three devices, 24 walks in all, and filed nine fixes. Talking to the
  orchestrator from any device (ov-2034) and reviewing a change from its ticket (ov-2032) are in review. Notifications
  that say what needs you (ov-1926) are on main.
- **Missing.** ov-2035 should start next. In ov-1923's "a day away" walk, reopening the tab landed on a dead terminal
  on both phone and laptop.
- **Stop.** Don't build ov-2039 (the Board's Needs you group) on its own in DOM unless it is a very small fix.
  Otherwise it belongs to the Board's port.

### 3. Orchestrator runs the engine
- **Moving.** ov-2028 and ov-2023 landed. The backlog is down to 17 cards.
- **Missing.**
  - Recovery from a usage limit (ticket 1).
  - Steering. On Dec 22 at 05:37 the manager's message to ov-1760's agent ended in "Couldn't confirm the engine agent
    got the message". ov-1749 has described this problem since Dec 8 (ticket 3).
- **Stop.** Leave the runner-move redesign (ov-1714, ov-1713, ov-1701) behind both of those. Nobody has asked for a
  move this week.

### 4. Engineering health
- **Moving.** ov-2026 landed. The weekly security review (ov-1953) is due Dec 24 and should skip what ov-2026 covered.
- **Missing.** A red Native workflow didn't reach anyone. The manager now reads it at each check-in, which is enough
  until ov-1972 makes it green. After that, a red run should be treated like any other red main.
- **Stop.** Nothing.

### 5. Fast iteration
- **Moving.** ov-2029 landed: a run at its review limit can only be re-scoped or split.
- **Missing.**
  - One combined list from all reviewers (ticket 4). ov-1926 was sent back twice on Dec 19 and three times on
    Dec 22, each time for a different defect. The defects were real, so the reviews are worth keeping.
  - A current CI figure. The last one is ov-1983's 12.4-minute median, against a goal of under 8.
- **Stop.** Stop sending ov-1760 back for new findings. It has been open since Dec 8, was split on Dec 22 to three
  dead-code items, and has since had two more design send-backs. One was a real layout regression. The latest, a
  missing empty state, could be its own ticket.

### 6. Less code
- **Moving.** ov-2027 (about −7k lines) is building. The week ending Dec 21 was **+22.6k** net lines, against +36.7k
  the week before, even with the C ABI and Plan view model deleted.
- **Missing.** ov-1992 and ov-1993 (about 1k lines of old web code) are ready to pull once ov-1760 lands. ov-1979's
  B6 to B8 need tickets.
- **Stop.** Nothing.

### 7. Calm web UI
- **Moving.** Only ov-1760.
- **Missing.** Nothing.
- **Stop.** Close the theme when ov-1760 lands, as the owner agreed. Move ov-1928 to Work from any device, and the
  parked cards to Native apps as notes for each screen's port.

### 9. Shared core, thin apps
- **Moving.** Nothing. It has no open cards, and its Next line names only closed tickets.
- **Missing.** Nothing that Native apps doesn't already own.
- **Stop.** Mark it done.

## The 5 most valuable next tickets

These are ranked, and leave out work already running or in To Do (ov-2044, ov-1972, ov-2025, ov-2043, ov-2027). Three
are new and two exist.

### 1. New. Engine: runs stopped by a usage limit carry on by themselves when it lifts
- **Theme:** Orchestrator runs the engine. Take ov-1686 (provider outages use up retries) in the same area next.
- **Intent:** On Dec 19 one limit stopped six runs for about 65 hours. The engine already knows when the limit lifts,
  because each card says "until Dec 22, 4am". Restarting still took a person or the orchestrator, which runs on the
  same provider and so was stopped too.
- **Acceptance:**
  - A run stopped at a usage limit restarts its stopped step within 5 minutes of the stated time, in the same worktree,
    keeping the reviews it had already passed. A test with a fake clock covers it.
  - Restarts respect the build slots. A run that hits the limit again waits for the new time and uses up no retries.
  - If the time can't be read, the run stays stopped and its card says so.
  - The owner gets one notice when the limit stops work and one when work resumes, not one per ticket.
- **Why first:** No other item on the board cost as much time, and it can happen again any week.

### 2. New. Native: the iPhone app signs in with a passkey
- **Theme:** Native apps
- **Intent:** This is plan item 7 of ov-1945. The owner's phone is an iPhone, and the Pixel is away until Jan 6.
  Android has this from ov-1965; iPhone only has the session key.
- **Acceptance:**
  - The iOS module creates and uses a passkey through Apple's own API, in place of today's two "not in the spike"
    errors. The app host serves the association file that ties the app to its domain.
  - The runner accepts the app's sign-in. The app's output is checked by the runner's own Rust code, as ov-1965 did.
  - The report lists the owner's steps to install through TestFlight. Signing keys stay with the owner.
  - It gets a security review, and ov-2026's N-6 (rules for the session key) is applied on iPhone.
- **Order:** After ov-1972, so that iOS has a passing CI job. It can run beside ov-2046. Reaching a real runner then
  needs ov-2022, which waits for ov-2044 and ov-2046.

### 3. Existing: ov-1749. A manager's message reaches a running engine agent
- **Theme:** Orchestrator runs the engine
- **Intent:** The owner's rule R-159 says the orchestrator is the main surface. It can't do that job if its messages
  don't reach the agents. The problem was filed on Dec 8, and a message went unconfirmed again on Dec 22.
- **Acceptance:** As written on the card, plus one line: the Dec 22 05:37 case on ov-1760 is explained in the report.
- **Then:** ov-1718 (a message reaches a freshly started orchestrator).

### 4. New. Engine: a ticket's reviewers all report before it goes back
- **Theme:** Fast iteration
- **Intent:** Code, design, architecture and security reviews run in sequence, and the first rejection sends the
  ticket back to build. Later reviewers then find their problems a round later. With a limit of three rounds, sound
  tickets are stopped for a re-scope. Both ov-1760 and ov-1926 were on Dec 22.
- **Acceptance:**
  - When a review rejects a ticket, the other reviews its files call for still run on the same commit. The ticket goes
    back once, with one list grouped by reviewer.
  - That counts as one round towards the limit.
  - If the code review finds that the change doesn't work at all, it can still send it back at once.
  - Tests cover one, two and all reviewers rejecting. The report compares rounds per ticket for the 10 tickets before
    and the first 10 after.
- **Risk:** The engine runs steps in a line, so this may be more than one review's work. If so, start with a design note.
  It also spends reviews on commits that will change, so check the usage cost in the 10-ticket comparison.

### 5. Existing: ov-2046. The app's embedded web pages are locked down
- **Theme:** Native apps
- **Intent:** This is ov-2026's N-4. ov-2022, the ticket that connects the app to a real runner, can't start until it
  lands. It is the only blocker on that path that nobody has started.
- **Acceptance:** As written on the card.
- **Then:** ov-2022, and ov-2045 before anyone but the owner installs the app.

Close behind: **ov-2035** (land on the Board after adding a runner), which is already next in its theme.

## Questions for the owner

1. **Publish the light design review?** (ov-2051 is waiting in Needs you.) Web screens that will be rebuilt in React
   Native would be checked only for working, accessibility and regressions.
   - (a) *Recommended.* Approve it. It carries out your Dec 18 decision against web-only polish (R-160).
   - (b) Decline, and keep the full design review on those screens.
2. **What should happen when Claude's usage limit is reached?** Ticket 1 makes work resume by itself, but doesn't
   prevent the stop.
   - (a) *Recommended.* Accept the stops, build ticket 1, and run fewer scheduled reviews (question 4).
   - (b) Also add a second provider, such as Codex, as the fallback for build steps. Work would continue, but you would
     pay for another plan, and its code would need the same reviews.
   - (c) Raise the Claude plan or its limit, if one is available.
3. **Should the iPhone be the first phone to run the native app for real?**
   - (a) *Recommended.* Yes. Build ticket 2 now, and test the Pixel after Jan 6. You would need to do one signing and
     TestFlight session.
   - (b) No. Keep Android first, prove what we can in CI (ov-2043), and wait for the Pixel.
4. **How often should this product review run?** The themes and most of the next steps here are the same as in ov-1982,
   so a daily review has little new to judge.
   - (a) *Recommended.* Twice a week, Monday and Thursday, plus whenever you change direction.
   - (b) Keep it daily.
   - (c) Weekly, with the security review.

## For the manager (no owner decision needed)

- Rewrite four Next lines that name closed tickets: Orchestrator runs the engine, Engineering health, Fast iteration,
  and Shared core (or close that theme).
- After ov-2044 lands, resume ov-1972, ov-2025 and ov-2043, which are held for it. Start ov-1972 first, because the
  other native work needs a passing CI job.
- Add a performance line to ov-2025: every ported screen stays within ov-1754's limits, including 16 ms to switch back.
- Update the runner once main is green. ov-2028's stale flag and ov-2029's review limit only work after that.
- Give ov-2011, ov-2019, ov-2020 and ov-2021 (one red main and three flaky tests) a theme, Engineering health. Three of
  them look like one problem in the `a_network_change_restarts_ice` tests, so try one ticket for all three.
- Run `scripts/ci-job-table.py --runs 5` for the CI figure, and file tickets for ov-1979's B6 to B8.
- Add ov-2042 (names and prices for the 5.6 models) to the next batch. Until it lands, usage figures for the models
  that now do all the work may be wrong or missing.

## Method and limits

- The board was read from the canary runner's database in read-only mode. Nothing was written to it. Owner quotes are
  as the manager recorded them. Times are PST.
- The 65 hours run from the first usage-limit failure (Dec 19 10:45) to the stated reset (Dec 22 04:00). The manager
  restarted work at 04:08.
- "No fallback model" comes from the 26 workflow definitions stored on the runner: none has ever set one.
- Weekly line counts come from `scripts/net-lines.py`. The timing figures for Needs you are ov-2005's own.
- "Not found on the board" means that I saw no ticket or note for it since Dec 19. It may have been done unrecorded.
- I didn't check main's CI on GitHub, since agents have no token (ov-1943), and I didn't run the app. The statement that
  Native CI has never passed is the manager's, from Dec 22.
- The board records that ov-2051 needs a person's approval, but not which rule requires it.
