# ov-2055: product review, Dec 24. Is the direction right, and what's next?

The fourth product review, after [ov-2030](../ov-2030/report.md) (Dec 22). It covers the Thursday, Dec 24 slot. The
board was read on Dec 23 at 16:47 PST, git at main `05c7ad7f8`. Times are PST unless they say Japan.

## Short version

- **The direction is right, and the largest open question is answered.** On Dec 23 the owner installed the app from
  TestFlight on their own iPhone, signed in and wrote "App works". ov-2030 had listed that path as having no ticket.
- **54 tickets closed in under two days,** 24 of them in Native apps. All five of ov-2030's top tickets landed.
- **The next goal should be a day's work done in the app, not only how it looks.** Signing in is proven. Answering,
  steering and reviewing in the app on a real phone aren't, and nobody has walked the owner's day in it.
- **When the app fails on the phone, we don't find out.** A normal build logs nothing and reports no crash. The owner has
  to notice and describe it, on a phone, until Jan 6.
- **The queue is thin behind the running work.** To Do holds one ticket. The seven native-look tickets mostly wait for
  ov-2088 and for each other, while Claude's doubled limits end on Jan 4.
- **Five of the six active themes have a stale Next line.** Four name only finished work, and Engineering health's names
  finished work and one review.

## What happened to ov-2030's recommendations

| ov-2030 | Now |
|---|---|
| 1. Runs resume after a usage limit | **Done** (ov-2052), live since Dec 22. No limit has been hit since, so it is untested for real |
| 2. iPhone passkey sign-in | **Done** (ov-2053), and proven on the owner's iPhone |
| 3. A manager's message reaches an agent, then ov-1718 | **Both done** |
| 4. All reviewers report before a ticket goes back | **Done** (ov-2054), live since Dec 23 13:05. Too early to measure: see Fast iteration |
| 5. Embedded pages locked down, then ov-2022 and ov-2045 | **All done.** The lock is proven on an Android emulator |
| Questions 1 to 4 | All answered (a), except that doubled limits run until Jan 4. The light design review is live |
| Stop filing screen ports until a phone reaches a runner | Missed by a few hours. The ports were filed on Dec 23 at 01:08, and ov-2022 landed at 03:22. No harm came of it |
| Don't build ov-2039 alone unless it is very small | **Built anyway, and it wasn't small.** It took 13 hours and 15 review verdicts, and reached main as this was being written. It did find a real fault: a second question on one ticket didn't reach open Boards |
| Close ov-2031, a duplicate of ov-2024 | **Not done** |
| Close Calm web UI and Shared core | Done |
| Rewrite Next lines that name closed tickets | Done then, but the new ones have gone stale |
| File ov-1979's B6 to B8 | Done, and all three landed |
| Re-measure main CI | **Not found on the board**, for the second review running |

## Per theme

### 1. Native apps
- **Moving.** Needs you, the Board, the ticket page and Landings are each one React Native screen on the phone and the web.
  The app reaches a real runner and has notifications. The iPhone Duo layout landed today. ov-2088,
  which settles the system parts for the native look (R-169), is in review.
- **Missing.**
  - Any report from the phone when something breaks (ticket 1).
  - A walk of the owner's day in the app (ticket 3). Known gaps: no Plan yet (ov-2074), no attaching files to a message,
    and only a runner's first workspace opens.
  - The orchestrator as one screen. The main surface (R-159) still has two versions, one for the app and one for the web, and
    no ticket joins them. ov-2094 restyles the conversation, so that is the time to do it.
  - Proof of notifications on a real phone. They were in the second build, and no note says that one has arrived.
  - A way to ship small fixes. The app takes no over-the-air updates until the owner makes a signing key, and
    `updates.farcooler.com` isn't served (ticket 5).
- **Stop.** Don't start ov-2093 to ov-2095 before ticket 3 reports: it may reorder them. Don't take more screenshots of the
  old look (ov-2086 already waits). Close ov-2031.

### 2. Work from any device
- **Moving.** ov-1923's fixes are on main, except ov-2040, which is in review. ov-2039's commits are there, and its card
  is still open.
- **Missing.** The next flows review. ov-1923 said weekly, and nothing on the board follows it. Ticket 3 is that review,
  done on the app.
- **Stop.** No more web-only flow fixes once ov-2040 lands, unless something is broken. ov-1688 (web reconnect after sleep)
  can wait: the app is now the phone's main client.

### 3. Orchestrator runs the engine
- **Moving.** Messages reach agents, a red main gets the next slot, and Needs you lists only what needs a person. On a
  copy of the live board that cut it from 36 items to 21. ov-1701 is building.
- **Missing.**
  - ov-1686: a provider outage still uses up a build's attempts. It stopped ov-2066 on Dec 22.
  - ov-2100: one test run suggests that a message can be lost as an agent's turn ends. It may only be the test. It is filed
    as a flaky test, but if it is real it breaks R-159, so find the cause soon.
- **Stop.** Leave the runner-move cards (ov-1713, ov-1714) alone. Nobody has asked for a move since Dec 6.

### 4. Engineering health
- **Moving.** The first fully green Native run was on Dec 23. The ICE flakes and four macOS failures are fixed. The weekly
  security review (ov-1953) is due Dec 24.
- **Missing.** The relay still gets the plain words of each notice, which only the retired apps used (ticket 4). ov-1953
  should cover what is new since Dec 19: the TestFlight signing job, the app's push path, and the `/app` page.
- **Stop.** Nothing.

### 5. Fast iteration
- **Moving.** Quick checks now run before the reviews. In a replay they caught 9 of the last 20 landing failures.
- **Missing.**
  - Speed. The goal is reviewed work on main within the hour. From first start to done, the median since ov-2030 is 3.7
    hours, including time on hold.
  - A verdict on ov-2054. Only two tickets have been built and closed since it went live, both with no rejection. For the 20
    before it, the median was 1 round and the mean 1.3.
  - Fewer restarts. Nine runner updates in two days interrupted 40 steps. Each resumed, but some were hit three times.
- **Stop.** Stop writing acceptance that agents can't prove. Four rulings in a row (R-165 to R-168) let work land without a
  device, a Mac or VoiceOver, some only after three review rounds. The native-look tickets already say this. Make it
  standard for every native ticket.

### 6. Less code
- **Moving.** Five deletions landed, the engine cutover code among them. ov-1993 is in review. Since ov-2030, main has
  grown by about 5,000 lines net, with the app's new screens included.
- **Missing.** ov-2074 should delete the Plan's web version. After it, the old frame and kits need one more audit.
- **Stop.** Nothing.

### Paused themes
Seven themes have been paused since November, with 24 open cards. Most still say "Paused Nov 14: feature work waits for
Fast iteration", which is no longer the reason. Three of them describe clients that have since been deleted or replaced: see
question 3.

## The 5 most valuable next tickets

Ranked. Work already running or in To Do is left out (ov-2088, ov-1701, ov-1787, ov-1993, ov-2039, ov-2040, ov-2074).
Tickets 1, 3, 4 and 5 are new and don't wait for the native look, so they can fill slots now.

### 1. New. Native: a crash or a failed connection on the phone reaches the runner
- **Theme:** Native apps
- **Intent:** The owner is the only tester and has no computer until Jan 6. Today a normal build logs nothing, so a fault
  reaches us only if the owner describes it. The old iPhone app had this (ov-797), after a crash had gone unseen for weeks.
  The runner's side of it is still in the code (`crates/daemon/src/crash_reports.rs`), with no app using it.
- **Acceptance:**
  - A native crash, a JavaScript error and a screen that fails to draw are each kept on the phone and sent to the
    owner's own runner at the next connection. A repeat shows as one item, not many.
  - A failed screen shows a sentence and a way back, not a blank page.
  - The last connection failures go too: when, which step, and the reason the app showed.
  - A report holds no message text, ticket title, token or key. It goes over the runner's own connection, never to the
    relay or a third party. The security review passes.
  - Account shows what was sent.
- **Risk:** That code accepts only a strict crash signature, on purpose. JavaScript errors and connection failures need the
  same care, so split them into a second ticket if this is more than one review's work.
- **Why first:** It makes every later build cheaper to fix, and matters most in the next two weeks.

### 2. Existing: ov-2089, then ov-2091 in two parts. The app looks native
- **Theme:** Native apps
- **Intent:** The owner's latest request (R-169), and the most visible one. ov-2088's draft finds that much of the dated look
  comes from one opaque header color and a hand-drawn tab bar.
- **Acceptance:** As on the cards, with ov-2088's changes:
  - ov-2089 also removes the opaque header, so the first build after it already looks different.
  - ov-2091 becomes two tickets: bars and headers, then sheets and menus.
  - ov-2091 starts only after ov-2088's tab bar check has passed in CI on main.
- **Then:** ov-2090 (icons) beside it, and ov-2092. Send the owner a TestFlight build after ov-2089 and after the bars.

### 3. New. Review (UX flows): the owner's day in the iPhone app
- **Theme:** Work from any device
- **Intent:** ov-1923 walked nine flows on the web and found dead ends that no single-screen review had. The same walk in
  the app shows what still sends the owner to Safari.
- **Acceptance:**
  - ov-1923's nine flows are walked in the app's own code against the workday runner, at iPhone Duo's folded and open sizes and
    at 390 px. Each has its taps, waits and dead ends beside the web's figures.
  - A second workspace, attaching a file, and coming back after seven days are included.
  - One list: what must work before the owner can go a day without Safari, ranked, each drafted as a one-review ticket.
  - It names what only the phone can show, as at most five things for the owner to try.
- **Order:** Now. It checks what works, not the look, so it doesn't wait for ticket 2.

### 4. New. Runner: notices reach the relay only sealed
- **Theme:** Engineering health
- **Intent:** ov-1926 set out to have the relay read nothing. ov-2075 found that the runner still sends each notice's plain
  title and subtitle as well, which can hold a ticket's title or an agent's question. Only the retired apps' notices
  used them. It said this needs its own ticket, and none was filed.
- **Acceptance:**
  - The runner no longer sends plain titles, subtitles, labels or question text to the relay. A test reads the whole
    request body for each kind of notice.
  - Web and iPhone notices still arrive, with the same words once opened, and the counts still match.
  - The relay drops the code that made notices from plain words. An older runner still works, and its plain words are
    neither stored nor logged.
- **Order:** Before ov-1953 finishes, so that review can check it.

### 5. New. Native: the update server is ready for the owner's Jan 6 session
- **Theme:** Native apps
- **Intent:** Every change to the app now needs a new TestFlight build and a free Mac. The first one took almost four hours, mostly
  waiting for a Mac.
  Signed updates (ov-2007) avoid that for JavaScript-only changes, which should be many of the native-look ones. Two
  things are missing: the owner's key, which needs a computer, and a server.
- **Acceptance:**
  - `updates.farcooler.com` serves stored, signed updates and holds no key, as `services/native/README.md` describes.
    It is tested with a throwaway key on a local instance.
  - An update with a missing or wrong signature, or for another build, is refused by the app. A test shows each.
  - One page for Jan 6, in order: make the key, build with its certificate, publish one update, see it on the iPhone, then the
    Pixel's checks (ov-2024). It says how long each step waits.
  - Anything that touches the live domain is listed for the owner to approve, not done.
- **Order:** Any time before Jan 4, while the limits are doubled.

**Close behind:** ov-1686 (outages and build attempts), ov-2100 (a message that may be lost), and switching workspaces in the
app. The runner's other three workspaces hold 33 open tickets, but none has moved
since Nov 26. If ticket 3 or the owner says they matter, switching moves up.

## Questions for the owner

1. **May the orchestrator send a new TestFlight build without asking each time?** So far you have approved both.
   - (a) *Recommended.* Yes, until Jan 6: at most one a day, only from a commit whose CI and Native runs are green, with
     a line saying what to look at. Your say is still needed for changes to signing or the app's permissions.
   - (b) No, keep asking for each one.
2. **What should the app reach first?**
   - (a) *Recommended.* A day without Safari. Colors, bars and lists (tickets 2 to 5 of the native look) go first, then
     whatever ticket 3 finds, then the rest of the look.
   - (b) The whole native look, then the gaps.
   - (c) The gaps first, then the look.
3. **Close three paused themes?** Mobile experience, Trustworthy agent view and Web client were written for apps and a web client
   that Native apps now replaces. They hold 12 open cards.
   - (a) *Recommended.* Close them. The orchestrator moves any card that still matters to an active theme and cancels the
     rest, with a list for you. Team mode, Teams and accounts, Marketing and Agents report back stay paused.
   - (b) Leave them paused.

**One thing to try on your phone,** if you haven't: install the second TestFlight build, open Account and press
**Turn On Notifications**. If it says "Far Cooler's relay can't send notifications to the app yet", step 3 of
`reports/ov-2075/README.md` fixes it from the phone.

## For the manager (no owner decision needed)

- File tickets 1, 3, 4 and 5 now, so that slots don't sit idle behind ov-2088.
- Read the first Native run with Xcode 27.1 before the next TestFlight build. No live build of ov-2098 had been
  read when this was written.
- Apply ov-2088's changes to ov-2089 to ov-2095 when it lands. It also found that no ticket covers the message bar above the
  tabs, and suggests adding it to ov-2094. That ticket should also replace the web's own orchestrator pane, and then
  needs splitting.
- Rewrite the Next lines. Suggested:
  - Work from any device: the app's flows review (ticket 3).
  - Orchestrator runs the engine: ov-1701, then ov-1686 and ov-2100.
  - Engineering health: ov-1953, and ticket 4.
  - Fast iteration: ov-1787, then the ov-2054 comparison.
  - Less code: ov-1993, then the audit after ov-2074.
- Update the runner once or twice a day, in one go, unless a fix is urgent. Nine updates interrupted 40 steps.
- Run `reports/ov-2054/rounds.py --since 1798059900000` once 10 tickets qualify, and `scripts/ci-job-table.py --runs 5` for the CI
  figure. Both need no ticket.
- Close ov-2031, and give ov-2099 a theme.
- File the next product review for Monday, Dec 28. No architecture or visual design review is on the board either. The
  visual one should wait for ov-2092.
- Plan for Jan 4: put work that needs many reviews before it, and cut scheduled reviews after it, as the owner agreed.

## Method and limits

- The board was read from the canary runner's database in read-only mode. Nothing was written to it. Owner quotes are as the
  manager recorded them.
- The 54 closed tickets are those marked done since ov-2030 closed (Dec 22 08:39), without workflow approvals. Three were flaky-test
  or red-main cards closed without their own run.
- The 3.7 hours is the median of the other 51, from their first move to In progress to done. For three of them that start was
  before ov-2030.
- Rounds come from `reports/ov-2054/rounds.py`, split at the runner update of Dec 23 13:05. ov-2039's 15 verdicts come from the same
  script, changed to include open tickets.
- The 5,000 lines are my own count from `git diff --shortstat 4b246194d..05c7ad7f8` over code files outside `reports/`. It isn't
  `net-lines.py`'s weekly rule, whose next full week ends Dec 28.
- "Logs nothing" is from reading `services/native/src`: only a test build has a log, and I found no error boundary or crash
  report. TestFlight may collect native crashes for the owner at Apple, which agents can't see.
- ov-2088's findings are from its branch at `07a919208`, still in review, so they may change.
- I didn't run the app, and I didn't check GitHub, since agents have no token (ov-1943).
