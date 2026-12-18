# ov-1922: product review, Dec 18. Is the direction right, and what's next?

The first daily product review. It covers the charter's Goals (Nov 9), the 12 active themes on Main
(d7401571), what landed Dec 15–18, the open tickets, and the owner's requests on ov-1 and this
week's tickets. Everything was read from the board (read-only) and git at `1e0115e8f` (origin/main `fbc7ade01`).

## Short version

- **Goal 1 (the orchestrator runs everything through the engine) is working day to day. But the
  board no longer says what needs the owner.** 11 tickets sit in `needs_decision`. None of them has a
  wait line. 7 of the 11 (ov-1919, ov-1930, ov-1933, ov-1942, ov-1944, ov-1948, ov-1958) already have
  their commits on main. So Needs you shows landed work as owner decisions. The owner said today
  that the rest of the app is there "to ensure that the user knows what the orchestrator is doing"
  (ov-1910, Dec 18 06:45). Making the board tell the truth comes first.
- **Goal 2 (much less code) has reversed since the apps were deleted.** From Nov 21 to Dec 11 the
  code went from 3,376 to 1,843 source files, a net change of about −298k lines. Since Dec 11 it is
  +63.5k/−17.0k lines in `.rs/.ts/.tsx/.mjs`, a net gain of about **+46k**. Rust is +31k/−8k of it, and
  `crates/daemon` alone +19k/−5k. Rust tests went from 7,900 to 8,205 *after* a plan meant to cut 2,000
  (reports/ov-1916). No theme measures code size any more: Less code's Next line is from Nov 21.
- **Native apps (Dec 17) contradicts Web first (Dec 5) and nobody has reconciled them.** Web
  first says "Native apps get no investment". Native apps plans a second UI codebase in which
  screens are ported one by one and web follows "later" (ov-1945 plan, phase 4 item 20). If the plan
  isn't changed, every screen will exist twice for months.
- **Fast iteration is the best-run theme.** Landing checks went from about 15 to about 4 minutes. The
  landing check's median wait fell from 23 to 9 minutes, and its CI wait from 30 to 15 (ov-1916).
  What still slows it down is review rounds and owner gates, not the machines. ov-1760 is in its
  fifth review round since Dec 8, and ov-1947 is on round six.
- **Half of the active themes have stale stories.** Six of the 12 have a story or Next line that
  names finished or cancelled tickets as still to do.

## Per theme

Each theme gets three questions: is it moving toward the goals, what's missing, and what should stop.

### 1. Work from any device (rank 1)
- **Moving, fast.** 14 tickets done Dec 15–18: the iPhone connects again (ov-1903), 7-day session keys
  (ov-1899, owner "Yes 7 days"), push again (ov-1904), the passkey in the first sheet (ov-1911), and
  reopen to the last runner (ov-1930). The owner picked layout option 2 (ov-1910) and asked that
  rotation not be "jarring and disruptive" (Dec 17 13:30).
- **Missing.** There is no ticket that proves the owner's day on a phone from start to finish. ov-1923
  (UX flows review) will look at it but doesn't own fixing it. Push still says nothing about *what*
  needs you (ov-1926 is in backlog).
- **Stop.** Don't build any more web-only phone polish beyond ov-1959/ov-1976 until Native apps
  settles what phones run (see question 1). Every web phone tweak could be redone in React Native.

### 2. Fast iteration (rank 2)
- **Moving.** 19 done, including ov-1892 (faster daemon checks), ov-1906 (a publish re-pins only what
  it must), ov-1914 and ov-1915 (CI to 12.9 min). ov-1966 (CI under 8 min) and ov-1974 (walks
  in the landing check) are running.
- **Missing.** The outcome's second half, "reviewed work reaches main within the hour", is never
  measured. The theme's own story names the real cost: "4–6 h gaps came from an empty To Do, long
  review rounds and owner gates". No ticket targets review rounds. ov-1760 (Dec 8, round 5) and
  ov-1947 (round 6) are the evidence, as are ov-1399 and ov-1410, both parked after 4 failed reviews.
- **Stop.** 16 backlog cards from Dec 6–11 (ov-1695, 1696, 1698, 1750, 1752, 1780, …) predate the
  5-slot, area-selected landing check. Many may no longer apply. Re-check or close them; don't build them blind.

### 3. Calm web UI (rank 3)
- **Moving.** All of Glacier's screens are on main (ov-1757/1758/1759, ov-1894/1897). ov-1760 retires
  the old views.
- **Missing.** Nothing decides which of the 10 backlog Glacier cards (ov-1934–1941, ov-1917, ov-1920)
  are still worth doing on the web if screens move to React Native.
- **Stop.** Once question 1 is answered, cut the Glacier backlog to what the web keeps. Visual
  polish on screens about to be ported is double work. ov-1919 (Storybook for every component) is
  on main and should become the bridge: build stories for the shared model, not for web-only parts.

### 4. Lean tests (rank 4)
- **Not moving toward its outcome.** All 12 plan items landed, but the Rust test count *rose* from
  7,900 to 8,205 and Rust test time stayed flat at 2,931 to 2,949 test-seconds (reports/ov-1916). The
  real gain was faster landings, which came from selecting tests by area.
- **Missing.** An outcome that matches what the data shows is worth doing. ov-1916 recommends option
  A (walks off CI's critical path). ov-1966 and ov-1974 carry it.
- **Stop.** Stop chasing the "2,000 fewer tests" number (question 2). The 8 old backlog cards
  (ov-1795–1804) were written for the count target. Re-rank them against landing minutes or close them.

### 5. Orchestrator runs the engine (rank 5, Goal 1)
- **Moving in practice, stale on the board.** All work goes through the engine on carson. Its Next
  line (Nov 20) lists ov-1697/1700/1702/1704/1705/1712, which are done, ov-1707, which is cancelled, and
  "restart ov-1367, 1399, 1410", which was closed Dec 15.
- **Missing.** The engine still needs a person for some of its outcomes. On Dec 15 the manager closed
  13 runs "by cancelling the run, because the engine can't mark a Failed run landed by hand". It
  declined ov-1735 by cancelling, "since the engine has no decline command". Today, tickets stop in
  `needs_decision` with no reason, from a `status_change` by `runner` and nothing else
  (ov-1944: 12:07 review, 13:06 needs_decision, with no note).
- **Stop.** Nothing here should stop. It should be re-ranked above Calm web UI, because it is Goal 1.

### 6. Shared core, thin apps (rank 6, Goal 2)
- **Stale.** Its story is about the 58 Android files that mirrored Swift. Those apps were deleted
  (Web first, Dec 5). ov-1392 is done and ov-1386 is cancelled.
- **Missing.** The ruling R-112 question now applies to *TypeScript*: Glacier's model (`protocol/`,
  `store/`, `sync/`) and the new `services/native`. Hermes can't run wasm, so for now the core can
  only reach React Native through a hidden DOM component (ov-1963) and later uniffi (ov-1945 plan item 5).
- **Stop.** Retire the Android-twin story. Rewrite the theme as "the core reaches React Native", or
  fold it into Native apps.

### 7. Engineering health (rank 8)
- **Moving, with security now first (owner, Dec 17).** ov-1927 found 1 Critical and 5 High
  findings, and they are being fixed (ov-1942, ov-1947, ov-1948 to ov-1952). C-1 still waits on
  the owner's secret steps 2–3 (ov-1942 note, Dec 17 21:10).
- **Missing.** S-1, "Whoever deploys app.farcooler.com holds every user's runners", is a product
  question as well as a fix. The Native plan's over-the-air updates "from our own signed server"
  have the same shape (question 4).
- **Stop.** 16 unthemed `Flaky test:` / `Red main:` cards from Dec 12–15 (ov-1809–1840, ov-1866) are
  still in backlog. ov-1916 found "no [rerun flakes] after Dec 15". Close the ones that haven't
  failed since, with that evidence.

### 8. Less code (rank 23, Goal 2)
- **Stalled since Nov 21.** Its Next line lists removals that are now done (ov-1400–1412) and "owner
  still to answer prune questions 6, 12, 14, 15, 21, 23, 25". No later note shows those questions answered.
- **Missing.** A measure. Code is growing again (+46k net since Dec 11) and nothing on the board shows it.
- **Stop.** Nothing should stop. The theme needs a second audit (ticket 4) and a place in the top 5.

### 9. Web first (rank 24) and 12. Native apps (rank 27)
- **These conflict.** The owner chose Expo React Native on Dec 17 ("no Tauri", over-the-air updates,
  macOS runners), and the ov-1945 spike says **Go**. Web first still says "Native apps get no
  investment". Native apps has no story or Next line. Its 4 backlog cards (ov-1963–1965, ov-1972) are
  plan items 3, 4, 6 and the iOS smoke test.
- **Missing.** The ov-1945 plan keeps the web on DOM Glacier until phase 4 ("Web on
  react-native-web, screen by screen"). Until then each ported screen exists twice, which works
  against Goal 2. The owner's Dec 18 call to put the orchestrator pane first is recorded on ov-1945
  but is not yet a card.
- **Stop.** Web first's leftover backlog (ov-1701, 1706, 1708, 1713, 1714, 1718, from Dec 7) is about
  runner moves, not web. Re-theme it or close it. Close Web first itself once question 1 is answered.

### 10. Direct connections and 11. Linux dev box
- **Done in fact.** Direct connections has 10 done, 1 backlog, and an empty story. Linux dev box has
  9 done and 2 cancelled, and the owner's Dec 5 ask (Ubuntu only) is met. Mark both themes done,
  with one line each.

### This review's own ticket
ov-1922 is filed under *Work from any device*. Slow reviews (ov-1922, 1923, 1924, 1953) should sit
under one theme, Engineering health or a new "Reviews" theme, so they don't inflate the progress
of a product theme.

## The 5 most valuable next tickets

They are ranked by value toward the two Goals per review-sized ticket. Security findings already
filed (ov-1942, ov-1947–1952) rank above all of these under the charter. These are new.

### 1. Needs you shows only what needs the owner, and says why
- **Theme:** Orchestrator runs the engine
- **Intent:** 11 tickets are in `needs_decision` with an empty wait line, and 7 of them are already
  on main. The owner can't tell what they owe, and the board counts landed work as open. The
  owner, Dec 18: the other screens exist "to ensure that the user knows what the orchestrator is
  doing". Every stop for a person must name its reason, who decides, and the choices.
- **Acceptance:**
  - A move to `needs_decision` without a wait line (reason, decider, options) is refused. There is a test
    for the refusal.
  - A ticket whose commits are all on origin/main and whose main CI is green closes as landed. This
    finishes ov-1958 for the cases it missed. There is a test with today's shape: group CI red,
    main green.
  - The manager can decline a ticket with a reason through one verb, with no cancel workaround (the
    ov-1735 case).
  - Needs you on the web shows the wait line as the row's text. A walk covers it.
- **Why first:** It serves both Goal 1 and the owner's stated purpose for the app. The evidence is
  on the board right now, and the change is small.

### 2. A third failed review re-scopes the ticket instead of sending it back again
- **Theme:** Fast iteration
- **Intent:** The theme's story says long review rounds are a main source of 4–6 h gaps. ov-1760
  has been in review since Dec 8 (round 5), ov-1947 is on round 6, and ov-1399 and ov-1410 were
  parked after 4. After the third send-back the engine should stop the loop. The ticket then gets
  split, re-briefed with the reviewer's open items as acceptance, or handed to a stronger model.
- **Acceptance:**
  - On a third `changes requested`, the run stops at the review step and writes a wait line listing
    the open items (this depends on ticket 1).
  - The manager can restart the ticket as a split or re-brief in one verb. The new run keeps the
    branch, starts with a fresh agent, and puts the open items in its acceptance.
  - Landings shows rounds per ticket. Report the count of tickets with 3 or more rounds over the
    last 14 days, before and after.
- **Why:** It goes after the largest remaining delay that the theme itself names. Landing time is now
  minutes, but review rounds take days.

### 3. Native: the first ported screen replaces its web twin
- **Theme:** Native apps
- **Intent:** The ov-1945 plan ports screens to React Native but moves web to react-native-web
  only in phase 4. Until then each screen exists twice, against Goal 2 ("much less code"). Take
  Needs you, already ported in the spike, all the way through: one React Native screen that
  serves web (react-native-web), Android and iOS. Delete the DOM Needs you, and measure what
  react-native-web costs in bundle size and walks.
- **Acceptance:**
  - Needs you on app.canary.farcooler.com renders from `services/native`'s screen through
    react-native-web. The web walk for Needs you passes unchanged.
  - The old web Needs you component and its tests are deleted, and the net line change is in the
    commit message.
  - The bundle size and first-paint delta against ov-1754's budget are reported. If over budget, stop
    and report rather than tune.
  - Keyboard and screen-reader behavior match the web version. The visual review step passes.
- **Why:** It decides early whether "one codebase" is real. If react-native-web can't carry a
  screen, the owner needs to know before phase 2 ports 7 more. Do this after question 1. The
  owner's orchestrator-pane-first order (Dec 18) still holds for the native-only path.

### 4. Less code: a second audit, of what landed since Dec 1
- **Theme:** Less code
- **Intent:** Since Dec 11 the code has grown by about 46k lines net (Rust +23k, crates/daemon +14k),
  and Rust tests rose from 7,900 to 8,205. The Nov 21 audits came before the engine cutover, Glacier,
  the relay rework and the native spike. Find what the two Goals don't need now, such as superseded
  engine paths, pre-Glacier web views, the 5 remaining `.swift` files, and test fixtures replaced by the
  fake runner. Rank it by lines and risk.
- **Acceptance:**
  - A research report under `reports/<key>/` lists deletion candidates, each with its path, lines, the
    evidence it's unused or superseded, and the owner decision it needs, if any.
  - It lists the 7 unanswered Nov 21 prune questions (6, 12, 14, 15, 21, 23, 25) again, with current
    evidence and a recommendation, for one owner answer.
  - It gives one-review deletion tickets, drafted for the manager to file.
  - The Landings page or the theme's Next line shows net lines per week (a proposal is enough).
- **Why:** Goal 2's own words are "much less code overall", and the trend has reversed without
  anyone seeing it. The audit is research-only and cheap. The deletions it leads to are some of the
  cheapest wins available.

### 5. Board hygiene: re-check the stale backlog against today's gate
- **Theme:** Engineering health
- **Intent:** 16 unthemed `Flaky test:` / `Red main:` cards (ov-1809–1840, ov-1866) and about 25
  Fast iteration and Web first cards from Dec 6–11 were written before the 5-slot runner, area-selected
  landing checks and the test clock. ov-1916 saw no rerun flakes after Dec 15. A stale backlog hides
  real next steps and makes "Keep To Do stocked" pick old work.
- **Acceptance:**
  - Each card gets one note: still failing or still needed (with evidence from main CI or nightly since
    Dec 15), or closed with the reason.
  - Every surviving card has a theme.
  - Each active theme's story and Next line names only live tickets. Six are stale today (see above).
  - Research and board edits only. No code changes.
- **Why:** It is cheap, unblocks better prioritizing, and gives the next product review a true board.
  It ranks last because it changes no product behavior.

Not ranked, because they already exist: ov-1926 (push says what needs you), ov-1976 (the
orchestrator docked from 744 px), ov-1966 (CI under 8 min). Ticket 3 is the one most likely to
change after question 1.

## Questions for the owner

1. **Native apps replaces Web first. What does the web client become?**
   - (a) *Recommended.* One codebase: React Native everywhere, with web through react-native-web,
     screen by screen *as each one is ported* (ticket 3). Close Web first, and stop web-only polish
     on screens due to be ported.
   - (b) Two front ends: native for phone, tablet and Mac, while DOM Glacier stays the web client
     indefinitely. This is faster to start, but every feature is built twice.
   - (c) Web first stays first: finish Calm web UI, then start native. Phones stay on the web for
     now.
2. **Lean tests' outcome says "about 2,000 fewer Rust tests". The count rose to 8,205, and ov-1916
   says a count cut won't buy landing time. What should the theme aim at?**
   - (a) *Recommended.* Landing minutes. CI under 8 min and a landing check under 2 min, without
     losing any catch from the last two weeks. Drop the count target.
   - (b) Keep a count target, but as a growth budget: new tests must replace old ones (ov-1916 option C).
   - (c) Close the theme as done, and fold what's left into Fast iteration.
3. **Goal 2 says "much less code overall". Code is up about 46k lines net since Dec 11. Should size
   be tracked or held?**
   - (a) *Recommended.* Track it and report weekly on Less code, with no hard limit, plus ticket 4's audit.
   - (b) A hard budget. A landing that adds net lines outside an allow-listed theme (for example, Native
     apps phase 1) needs a reason in the landing record.
   - (c) Neither for now. Growth is expected while native is built.
4. **S-1 says whoever deploys app.farcooler.com holds every user's runners. Native over-the-air
   updates "from our own signed server" have the same shape. What level is acceptable?**
   - (a) *Recommended.* Accept for now, behind C-1's protected deploy environments (ov-1942, waiting
     on your steps 2–3). Require a signed update that the native app pins, with the key off the
     server, before any user other than you.
   - (b) Also require a fresh passkey for any key or device change from the hosted web (ov-1948
     already does this for adding keys), and treat the native app as the trusted client.
   - (c) Neither. Reproducible, signed web bundles before others use it.
5. **The Nov 21 prune questions 6, 12, 14, 15, 21, 23 and 25 are still open on Less code.** Answer
   them now from the Nov reports, or wait for ticket 4 to restate them with current evidence?
   *Recommended:* wait for ticket 4, so you answer once against today's code.

## For the manager (no owner decision needed)

- Close the 7 `needs_decision` tickets whose commits are on main once their main CI is green. Your
  standing rule is "on main + CI green = close it".
- Rewrite the stale stories and Next lines on Orchestrator runs the engine, Shared core, Less code
  and Web first. Mark Direct connections and Linux dev box done.
- Move Orchestrator runs the engine and Less code (the two Goals) up the ranking. Today they are
  5th and 23rd, behind UI polish.
- File the owner's Dec 18 "orchestrator pane first" as a Native apps card. It is on ov-1945 but not on the board.
- File the next product review (Dec 19) when this one lands.

## Method and limits

- Board read with `sqlite3 -readonly` on the canary runner's `farcooler.db`: themes, tickets, theme
  links and notes. Nothing was written. Owner quotes are as the manager recorded them in notes.
- "Landed Dec 15–18" means tickets moved to done since Dec 15 00:00 UTC. Some of those are the
  Dec 15 cleanup of old tickets, not new work.
- Line counts come from `git diff --shortstat` on `.rs/.ts/.tsx/.mjs` between `043baa73b` (last
  commit before Dec 11) and `1e0115e8f`. They include tests and generated files.
- `needs_decision` "on main" means at least one commit whose subject starts with the key is on
  origin/main. I did not check whether each one is complete.
- The review took about 45 minutes, inside the one-hour limit.
