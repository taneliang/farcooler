# ov-1982: product review, Dec 19. Is the direction right, and what's next?

The second daily product review, following reports/ov-1922 (Dec 18). It judges the board and themes against
the charter's two Goals (Nov 9), the owner's Dec 17–18 direction (native through Expo, R-159 "the
orchestrator is the main surface; every other screen supports it", security first), and the owner's answers
to ov-1922's five questions (R-160 to R-163, and Deletions A–E plus Q25 on ov-1979). The board was read
read-only. Git was read at `d197eb891` (origin/main `9d46474c6`).

## Short version

- **Yesterday's review was acted on almost in full.** All five recommended tickets were filed, and four have
  landed: ov-1977 (Needs you says why), ov-1978 (a third failed review re-scopes), ov-1979 (second audit)
  and ov-1980 (board hygiene). The fifth, ov-2005 (Needs you through react-native-web replaces the DOM
  screen), is in review and passing design review pixel for pixel. `needs_decision` went from 11 tickets
  to 1 (ov-1, the working agreement). The owner answered all five questions.
- **Goal 2 turned around in a day.** Since ov-1922's commit (`1e0115e8f`), `.rs/.ts/.tsx/.mjs` went
  +15.2k/−41.2k, a net of about **−26k** lines. Rust alone was about −27.7k. The approved deletions did it:
  the C ABI (ov-1999), the native Plan view model (ov-2000), the rtc-sctp tests (ov-2001), the neutral
  pipeline (ov-2002), panes outside the engine (ov-2003), and pre-engine landings (ov-2004). Since Dec 11
  the net growth is now about +20k, down from +46k.
- **Security first is being honored.** Every ov-1927 finding has landed (ov-1942, ov-1947 to ov-1952).
  Fast per-ticket security and architecture reviews are in the workflow (ov-1971), and signed OTA
  (R-163) is in review as ov-2007. The gap is timing. The new native trust surface is arriving this week:
  Android passkeys and the Keystore key (ov-1965), the core in a hidden DOM component (ov-1963), the
  native WebRTC dial (ov-2022) and OTA (ov-2007). The next holistic security review is not until Dec 24 (ov-1953).
- **R-160 ("no web-only polish on screens due to be ported") isn't reflected on the board yet.** Calm
  web UI still ranks 3rd and still lists 13 DOM Glacier polish cards (ov-1917, ov-1920, ov-1928, ov-1929,
  ov-1934 to ov-1941, ov-2013, the last filed today). Work from any device's Next line still builds the
  width bands (ov-1959) and the docked orchestrator (ov-1976) in DOM Glacier, while Native apps is porting
  that same orchestrator pane (ov-1981). Native apps, the owner's chosen direction, still ranks 27th of 27.
- **Next lines go stale within a day.** The rewrite at Dec 18 20:28 is already wrong in 7 of 12 active
  themes, because work lands faster than anyone rewrites them. The 30 Nov-era cards under Orchestrator
  runs the engine and the iOS, Mac and Android cards under Engineering health were outside ov-1980's scope
  and are still open.

## Per theme

Ranks are the board's ordinals. Each theme answers three questions: moving, missing, stop.

### 1. Work from any device (rank 1)
- **Moving.** 11 done since Dec 18 00:00, including ov-1930 (reopen to the last runner) and ov-1944 (revoke
  a browser's session key). ov-1926 (push says what needs you) and ov-1923 (UX flows review) are running.
- **Missing.** A decision on *where* ov-1959 (width bands) and ov-1976 (docked orchestrator) get built.
  Under R-160 and R-159, the docked orchestrator is the main surface, so it should be built once, in the
  React Native shell. Today it is planned twice: in DOM Glacier (ov-1976) and in native (ov-1981).
- **Stop.** Don't start ov-1959 or ov-1976 on DOM Glacier (question 2, ticket 1). Passkey and session work
  (ov-1957) and push (ov-1926) aren't screen-bound, so they continue.

### 2. Fast iteration (rank 2)
- **Moving.** 17 done since Dec 18, including ov-1966 and three follow-ups (ov-2015, ov-2016, ov-2017,
  landed today) toward CI under 8 min, ov-1978 (re-scope after a third failed review), ov-2010 (merge-commit
  branches land without looping) and rounds per ticket on Landings.
- **Missing.**
  - Nobody has measured main CI since today's three follow-ups. ov-1983's last figure was a 12.4-min
    median, with no run under 8.
  - ov-1978's re-scope is being bypassed by hand. ov-1760 (in review since Dec 8) hit its design send-back
    limit at Dec 19 05:11, and the manager "retried after the design limit" 11 minutes later. It drew two
    more design findings by 14:44. The send-backs are about wording and spacing on DOM screens that R-160
    says will be ported.
- **Stop.** Stop applying the full native-desktop design bar to DOM screens that are due to be replaced
  (ticket 5).

### 3. Calm web UI (rank 3)
- **Moving, but in the direction the owner just ruled against.** ov-1919, ov-1932 and ov-1933 landed.
  ov-1760 (retire the old views) is deletion and worth finishing.
- **Missing.** No card says which DOM work survives R-160. Only accessibility bugs (ov-1928) and deletions
  (ov-1760, ov-1992, ov-1993) clearly do.
- **Stop.** Park or cancel ov-1917, ov-1920, ov-1929, ov-1934 to ov-1941 and ov-2013 until each screen's
  native port is scheduled, then rebuild them as part of that port. Fold the theme into Native apps once
  ov-1760 lands (question 1).

### 4. Lean tests (rank 4)
- **Done in substance.** R-161 moved its aim to landing minutes, which is Fast iteration's outcome. Its
  Next line names ov-1966 and ov-1983, both done. Its outcome text still says "about 2,000 fewer Rust tests".
- **Missing.** Nothing new. Its three open cards (ov-1967, ov-1969, ov-1986) are flaky tests and a fixture leak.
- **Stop.** Close the theme and move its three cards to Engineering health (question 1).

### 5. Orchestrator runs the engine (rank 5, Goal 1)
- **Moving on what matters most.** ov-1977 landed: a move to `needs_decision` without a wait line is
  refused, and Needs you shows why. Its follow-on red main (ov-1998) was fixed the same evening.
- **Missing.**
  - R-159 has no home. This theme is about the engine, but the owner's direction is about the
    *surface*. The work that makes the orchestrator the place the user works is spread across other themes:
    the native pane (ov-1981, Native apps), the docked pane (ov-1976, Work from any device), push
    (ov-1926), and steering (ov-1749 "a manager's message reaches a running engine agent", ov-1718
    "tell reaches a fresh orchestrator", here).
  - 30 of its 35 backlog cards predate Dec 7, and several name deleted apps or superseded designs: ov-874
    "iOS: the plan reads like an assembly line", ov-851, ov-867, ov-872, ov-882. ov-1672 ("a landed ticket
    can be closed as done") and ov-1652 look covered by ov-1958 and ov-1977.
  - 4 "Workflow published — review change" records (ov-1877 since Dec 15, ov-1912, ov-1975, ov-2014) sit in
    `in_review` with no reviewer. R-156 lets the manager publish without asking, so they are logs, not reviews.
- **Stop.** Nothing should stop. Move steering (ov-1749, ov-1718) ahead of the runner-move redesign
  (ov-1714, ov-1713, ov-1701): steering serves R-159 today, and a workspace move has no requester this week.

### 6. Shared core, thin apps (rank 6, Goal 2)
- **Moving through other themes.** ov-1997 generates Glacier's entities from Rust and checks `wasm.d.ts`
  (ov-1924 T5). ov-1963 puts the core on Hermes. The C ABI is gone (ov-1999).
- **Missing.** Its Next line says further twins wait on ov-1964 and ov-1963, which are both done. It still
  owns ov-1025, "legacy-phase code and cutover tool go": ov-1924's T11, about −7k lines, which waits on an
  owner ruling that the engine cutover is complete (question 3, ticket 3).
- **Stop.** As ov-1922 said, retire the Android-twin story. Rewrite the theme as "the core reaches React
  Native, and glacier-core holds no feature logic".

### 7. Engineering health (rank 8)
- **Moving, the strongest day on the board.** 20 done: every security finding, ov-1971 (per-ticket
  security and architecture reviews by path), ov-1924 (architecture review) and its T1 to T5 refactors
  (ov-1994 to ov-1997, ov-1999), and two macOS CI reds.
- **Missing.**
  - A security pass over the native trust surface before it reaches anyone (ticket 2).
  - Its Next line names "owner decisions ov-1949, ov-1950 and ov-1951" and ov-1971, all four done.
  - Ten backlog cards target the deleted Mac, iOS and Android apps or the old train: ov-842, ov-899,
    ov-902, ov-905, ov-994, ov-1431, ov-1432, ov-1479, ov-889 and ov-903.
- **Stop.** Close the app-platform cards. Nothing builds or runs those apps any more.

### 8. Less code (rank 23, Goal 2)
- **Moving: the best day since the app deletion.** 13 done, about −26k net since yesterday. ov-2006 adds
  `scripts/net-lines.py` and the weekly figure (R-162).
- **Missing.**
  - The B6 to B8 candidates from ov-1979 have no tickets: the Workflow Runs tool after ov-1760, the runner
    move rehearsal script, and archiving old reports. B8 alone is 488k lines of `reports/` and
    `.claude/agent/reports` in every checkout.
  - ov-1689 ("drop the app-only C interface") duplicates ov-1999, which is done. ov-1420 (iOS composer) and
    ov-311 (Pages as native views) are moot.
- **Stop.** Close ov-1689, ov-1420 and ov-311. Move the theme up the ranking: it is one of the two Goals,
  and it just showed it can deliver.

### 9. Web first (rank 24), 10. Direct connections (rank 25), 11. Linux dev box (rank 26)
- Web first was closed by R-160, and its story says so, but its state is still `active`. Linux dev box has
  no open cards and says "Done". Direct connections has one card left, ov-1603 (expired TURN credentials).
- **Stop.** Mark Web first and Linux dev box done. Move ov-1603 to Engineering health and mark Direct
  connections done.

### 12. Native apps (rank 27)
- **Moving, now the most consequential theme.** ov-1962, ov-1963 and ov-1964 are done. ov-1965 (Android
  sign-in), ov-2005 (the first react-native-web screen) and ov-2007 (signed OTA) are in review. ov-1981
  (orchestrator pane, the owner's order) is running.
- **Missing.**
  - ov-1972 (the iOS Simulator smoke test in CI) is "first" on the Next line, but it has sat in backlog
    since Dec 18 12:24 with no run. Without it, iOS has no CI proof at all.
  - ov-2022 (native dials a remote runner over WebRTC) has no theme.
  - Nothing names the screens after the orchestrator pane. The ov-1945 plan's phase 2 has seven of them.
  - ov-2005's bundle-size and first-paint numbers against ov-1754's budget should decide whether to
    continue screen by screen. They aren't on the board yet.
- **Stop.** Nothing should stop. It should rank first (question 1).

## The 5 most valuable next tickets

They are ranked by value toward the Goals and the owner's Dec 17–18 direction, per one-review ticket.
Ticket 2 is security and ranks first under the charter whatever the order here. These are new.
ov-1972 and ov-1749 already exist, so they are not repeated here, but they should be pulled forward.

### 1. Native: the docked orchestrator and the width bands, built once in the React Native shell
- **Theme:** Native apps (replaces ov-1959 and ov-1976 under Work from any device)
- **Intent:** R-159 makes the orchestrator the main surface, and R-160 rules out web-only work on screens
  due to be ported. The owner's chosen layout (ov-1910 option 2: width bands, the orchestrator docked beside
  the page from 744 px) is planned today in DOM Glacier (ov-1959, ov-1976) *and* the pane is being ported
  (ov-1981). Build the shell layout once in `services/native`. It serves web through react-native-web, as
  ov-2005 does for Needs you, and phones and tablets natively.
- **Acceptance:**
  - The five width bands, the height rule and 44 px touch rows from ov-1959 exist as one layout component
    in `services/native`. Web renders it through react-native-web.
  - From 744 px the orchestrator pane (ov-1981) is docked beside the page on every ported screen. Below
    744 px it opens full-screen. Rotation keeps the conversation and its scroll position (the owner's
    "not jarring", Dec 17).
  - Captures at 390, 744, 1024 and 1280 px, light and dark, on web and the iOS Simulator. The visual review
    passes.
  - ov-1959 and ov-1976 are closed as replaced, and the commit message gives the net line change.
- **Why first:** It is R-159 and R-160 in one change, it prevents the largest piece of double work now on
  the board, and it gives every later port a shell to land in. It starts after ov-1981 and ov-2005 land.

### 2. Security: a focused review of the native trust surface before any device but the owner's
- **Theme:** Engineering health
- **Intent:** The owner put security first (Dec 17), and R-163 requires signed OTA before any other user.
  Four new trust boundaries arrive this week, while the weekly review is set for Dec 24 (ov-1953):
  - Android Credential Manager passkeys and the Keystore session key (ov-1965)
  - the core's wasm in a hidden DOM component on Hermes (ov-1963), covering what origin it runs in, what it
    can reach, and what the RN side can inject
  - the native WebRTC dial and passkey sign-in to a remote runner (ov-2022)
  - OTA signing and key pinning (ov-2007)

  Review them together, as a threat model rather than per ticket.
- **Acceptance:**
  - `reports/<key>/report.md` gives a threat model for the native client: assets, boundaries, attacker
    positions (a malicious update server, a hostile web view, a stolen phone, the relay), and how each
    shipped control holds. Each claim cites file:line.
  - Findings are ranked Critical, High, Medium or Low, with one-review fix tickets drafted for the manager.
  - ov-2022 does not land before this report. A Critical or High finding blocks the Native apps theme's
    next landing until it is fixed or waived by the owner.
  - Opus, as the charter asks for security work. Read-only.
- **Why:** It is cheap, it is security first applied at the right moment, and it is the gate R-163 already
  implies. ov-1953 can then stay weekly and cover the rest.

### 3. Delete the engine cutover scaffolding (ov-1924 T11, ov-1025)
- **Theme:** Less code (move ov-1025 here from Shared core)
- **Intent:** The engine has run every ticket on carson since Dec 6 (Orchestrator runs the engine's story),
  and ov-2003 just made the engine the only way to start a ticket. The legacy phase, the cutover tool and
  their tables (`engine_cutover_*`, the `legacy` phase checks in every fence trigger) remain. ov-1924 sizes
  them at about −7k lines in store and daemon. They also cause the cutover test that fails under agent
  sessions (a known gate nuisance). This needs the owner's ruling that the cutover is complete (question 3).
- **Acceptance:**
  - After the ruling: the legacy phase and the cutover tool are removed. The fence triggers drop their
    `phase != 'legacy'` conditions and always apply. The cutover tables are dropped by an additive-safe
    migration that is rehearsed on a copy of the live database, as the charter requires for one-way
    migrations. A data-safety review is attached.
  - The net line change is in the commit message, and the weekly net-lines figure shows it.
  - Tests for the legacy path are deleted, not rewritten.
- **Why:** It is Goal 2's largest remaining single deletion, and it removes a "which world are we in" branch
  from every engine write. That is also Goal 1's "more deterministic system".

### 4. Board: a Next line can't name a closed ticket, and the stale backlog closes
- **Theme:** Orchestrator runs the engine
- **Intent:** ov-1980 rewrote every Next line at Dec 18 20:28. Less than a day later, 7 of 12 active themes
  name closed tickets as still to do (Fast iteration, Lean tests, Orchestrator runs the engine, Shared core,
  Engineering health, Less code, Native apps). Hand rewrites can't keep up with how fast work now lands.
  Make the board say when a Next line is stale, and finish the backlog pass ov-1980 left out of scope.
- **Acceptance:**
  - The board flags a theme whose Next line or story names a ticket that is `done` or `cancelled`, both
    where the orchestrator reads `plan` and on the web Board. A test covers a theme naming a closed key.
  - One-time pass, with a note on each card: the 30 pre-Dec 7 cards under Orchestrator runs the engine, the
    app-platform cards under Engineering health (ov-842, ov-899, ov-902, ov-905, ov-994, ov-1431, ov-1432,
    ov-1479, ov-889, ov-903), and ov-1689, ov-1420 and ov-311 under Less code. Each is kept with a theme or
    closed with the reason (deleted app, superseded by a named ticket, or no requester).
  - The 4 "Workflow published — review change" records close as logged under R-156, or the workflow stops
    opening them as `in_review`.
  - Status writes go through the manager. ov-1980 could not write statuses from its session, so the brief
    says so up front.
- **Why:** The owner's R-159 reason for every other screen is "shows what [the orchestrator] is doing".
  A board whose plan text is wrong by the next morning fails that. The change is small, and it also keeps
  "Keep To Do stocked" from picking dead cards.

### 5. Review: a ported-soon screen gets the light design review, and a re-scope can't be retried past
- **Theme:** Fast iteration
- **Intent:** ov-1760 has been in review since Dec 8. It reached the design send-back limit at Dec 19
  05:11, was retried by hand, and drew two more wording and spacing findings by 14:44. Those findings are on
  DOM screens that R-160 marks for porting. ov-1978's re-scope exists to end such loops, and a manual retry
  undid it. Route DOM screens on the port list to the light design review (function, accessibility,
  no regressions from the base). Make a re-scoped ticket restart only as a split or re-brief, as ov-1978
  intended.
- **Acceptance:**
  - The design-review routing reads a list of DOM screen paths due to be ported. Changes there get the
    light review: function, accessibility, no visual regression against the base, and no new polish asks.
    A test covers both routes.
  - After the send-back limit, the engine offers only split or re-brief. A plain retry is refused with a
    reason. A test covers the refusal.
  - ov-1760 lands on its current fix round or is split by this rule. Report its rounds before and after.
  - Published by the manager under R-156, and recorded on the board.
- **Why:** Review rounds are the largest delay Fast iteration's own story names, and ov-1760 is the
  clearest case on the board. It also stops spending Opus design reviews on screens about to be deleted.

Not ranked, because they already exist and only need pulling forward: **ov-1972** (the iOS Simulator smoke
test in CI, in backlog since Dec 18), **ov-1749 and ov-1718** (steering reaches running and fresh agents,
which serves R-159), and **a re-measure of main CI** after ov-2015 to ov-2017 (ov-1983's script, 5 runs).

## Questions for the owner

1. **Re-rank the themes to match the Dec 17–18 direction?**
   - (a) *Recommended.* Native apps 1st, Work from any device 2nd, Orchestrator runs the engine 3rd,
     Engineering health (security) 4th, Fast iteration 5th, Less code 6th. Fold Calm web UI into Native apps
     once ov-1760 lands. Close Lean tests (its R-161 aim is Fast iteration's outcome), Web first, Linux dev
     box and Direct connections.
   - (b) Keep today's order, and only close the four done themes.
   - (c) Something else. Name the top three.
2. **The 13 DOM Glacier polish cards and the DOM width bands and docked orchestrator (ov-1959, ov-1976):
   build, park or move?**
   - (a) *Recommended.* Park the polish cards. Build the bands and the docked orchestrator once, in the
     React Native shell (ticket 1), after ov-2005 shows that react-native-web carries a screen within
     budget. Keep accessibility bugs (ov-1928) and deletions (ov-1760, ov-1992, ov-1993) on the web.
   - (b) Build ov-1959 and ov-1976 on DOM now because the owner works from a phone every day, then port
     them. This is faster for the owner this week, but the layout is built twice.
   - (c) Keep everything, as today.
3. **Is the engine cutover complete, so that the legacy phase and the cutover tool can go (ov-1025, about
   −7k lines, ticket 3)?**
   - (a) *Recommended.* Yes. Every ticket has run through the engine since Dec 6, and ov-2003 removed the
     last way to start one outside it. Delete it, with a rehearsed migration and a data-safety review.
   - (b) Not yet. Keep the rollback path until the native app ships to a second user.
4. **Pull a native-focused security review ahead of Dec 24 (ticket 2)?**
   - (a) *Recommended.* Yes. Run it now, and hold ov-2022 (the native WebRTC dial) until it reports.
     ov-1953 stays on Dec 24 for everything else.
   - (b) No. Rely on the per-ticket security reviews (ov-1971) and keep Dec 24.

## For the manager (no owner decision needed)

- Mark Web first and Linux dev box `done` (ov-1980's status list was applied at Dec 18 20:38, so both have
  no open cards).
- Rewrite the 7 stale Next lines named under ticket 4 until ticket 4's check exists.
- Give ov-2022 a theme (Native apps). Move ov-1025 to Less code.
- Pull ov-1972 (iOS smoke test) forward. The Next line has said "first" since Dec 18 with no run.
- File tickets for ov-1979's B6 (the Workflow Runs tool, after ov-1760), B7 (the runner move rehearsal
  script) and B8 (archive `reports/` older than 30 days to a tag). B8 needs no owner answer: git keeps the
  files.
- Don't retry ov-1760 past its limit again. Re-brief it with the two open design items as its acceptance,
  or land it and move them to ov-2013.
- File the next product review (Dec 20) when this one lands. Put the slow reviews (ov-1923, ov-1953, this
  one) under one theme so they don't count toward product themes' progress.

## Method and limits

- Board read with `sqlite3 -readonly` on the canary runner's `farcooler.db`: themes, tickets, theme links,
  notes and rulings for workspace Main (d7401571). Nothing was written. Owner quotes are as the manager
  recorded them.
- "Since yesterday" means since ov-1922 landed (Dec 18 15:51 UTC) for tickets, and since `1e0115e8f` for
  git. "Done since Dec 18" in theme counts means status `done` after Dec 18 00:00 UTC. Some are ov-1980's
  bookkeeping closes of cards that landed under other keys.
- Line counts come from `git diff --shortstat` on `.rs/.ts/.tsx/.mjs`, `1e0115e8f..d197eb891`. They include
  tests and the vendored rtc-sctp deletions (ov-2001, about 8.6k). `scripts/net-lines.py` has no whole week
  since Dec 14 yet. Its Dec 14 row is +36.7k.
- "Stale Next line" means the line names, as still to do, a ticket whose status is `done` or `cancelled`.
- Main CI after ov-2015 to ov-2017 was not measured. GitHub isn't reachable with the agent's placeholder
  token (ov-1943), and the charter forbids load runs on carson.
