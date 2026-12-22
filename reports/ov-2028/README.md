# ov-2028: the backlog pass, Dec 19

Every card below has a note saying why. **No status was set**: status writes go through the manager
(ov-1980 could not write them from its session, so the brief says so). Run these with `--actor manager`:

    task set <key> --status cancelled   for: ov-851 ov-867 ov-872 ov-874 ov-882 ov-1112 ov-1174 ov-1175 ov-1212 ov-1227 ov-1384 ov-1394 ov-1436 ov-1437 ov-1438 ov-1450 ov-1474 ov-1481 ov-1672 ov-1694 ov-842 ov-899 ov-902 ov-905 ov-994 ov-1431 ov-1432 ov-889 ov-903 ov-1689 ov-1420 ov-311
    task set <key> --status done        for: ov-1877 ov-1912 ov-1975 ov-2014

Publication records open `done` from this ticket on, so no new ones pile up once a runner has it.
Until then they still open: ov-2041 (Dec 22) is one, with no note, and closes the same way:

    task set ov-2041 --status done

## Say if these are still wanted

- ov-851 (the dashboard vision rewrite) and ov-1450 (tmux load) were the owner's own asks.
- ov-1432 (the app reconnects at once) is closed for the deleted app; the ask still holds for the Expo app.
- ov-1479 was listed by ov-1982 as an app-platform card. It is a runner test, so it is kept.
- ov-1982 guessed ov-1652 was covered by ov-1958 and ov-1977. It isn't, so it is kept.

## Every card

- **ov-851** close as cancelled: no requester: the vision memo was delivered Oct 28; the rewrite asked for on Oct 31 has not been started since Nov 5. Owner-requested, so say if it is still wanted.
- **ov-867** close as cancelled: superseded by ov-1758, which redrew the Plan around order; the Mac and iPhone mockups it asks for are for deleted apps.
- **ov-872** close as cancelled: superseded: lanes were removed under ov-872's own commits and the engine does the building, review and landing (its landing groups are ov-958).
- **ov-874** close as cancelled: deleted app (the Swift iOS app, ov-1547).
- **ov-882** close as cancelled: superseded by ov-1758: a running row on the web Plan says who is at which step; the Mac agent list is deleted.
- **ov-1112** close as cancelled: superseded by ov-1114 (pinned script decisions at fixed points); no one has asked for the built-in rules since Nov 14.
- **ov-1135** keep: anchor card for the hourly check-in; closing it suspends the check-ins.
- **ov-1169** keep: not built (dependencies hold a ticket, but it does not start from the other's candidate); ov-1192 builds on it.
- **ov-1174** close as cancelled: superseded by ov-1154: a fold conflict names its members, and only those leave the group while the rest fold again.
- **ov-1175** close as cancelled: superseded by ov-1222 (a failed gate ejects the named breakers and requeues the rest).
- **ov-1176** keep: not built: the fold still cherry-picks each commit (coding_verbs.rs).
- **ov-1192** keep: owner's idea, not built; serves landing speed.
- **ov-1202** keep: not on main; serves landing speed, so Fast iteration is a fair home.
- **ov-1212** close as cancelled: superseded by ov-1600: a ticket can be pulled from a gating group, which stops and restarts without it.
- **ov-1227** close as cancelled: superseded by ov-1978 (a third failed review re-scopes).
- **ov-1384** close as cancelled: superseded by ov-1620: workflow resolve settles an agent's review step.
- **ov-1389** keep: ruling R-136 research on caller identity; not done. Engineering health is a fair home.
- **ov-1394** close as cancelled: deleted app: the display-off failure came from the Swift app's tests.
- **ov-1436** close as cancelled: no requester: follow-up of ov-1429; the web Plan no longer reads plan.get (ov-1758) and the charter forbids replays on carson.
- **ov-1437** close as cancelled: no requester: measurement follow-up of ov-1429, never scheduled.
- **ov-1438** close as cancelled: no requester: measurement follow-up of ov-1429, never scheduled.
- **ov-1450** close as cancelled: no requester: measurement follow-up of ov-1429. The owner saw the tmux load on Nov 23, so say if it still shows.
- **ov-1474** close as cancelled: deleted app (the Mac Engine view).
- **ov-1477** keep: not shown fixed: ov-1154 and ov-1542 name members and excuse the return, but nothing shows the Nov 26 case folds.
- **ov-1481** close as cancelled: superseded by ov-1620: resolve now restarts a stuck review without cancelling the run. The automatic restart after a wait is not built.
- **ov-1652** keep: not built: no way to say a run never lands. ov-1958 and ov-1977 do not cover it.
- **ov-1667** keep: not shown fixed: a refused publish now says why, but the Dec 5 case (draft left pending) has no test.
- **ov-1672** close as cancelled: superseded by ov-1958 (closes as landed once main is green, or workflow move --to done).
- **ov-1683** keep: not built: the reason is still the first log line that says error or failed.
- **ov-1694** close as cancelled: deleted app: the CLI link was reclaimed by the Mac app.
- **ov-842** close as cancelled: deleted app (Mac).
- **ov-899** close as cancelled: deleted app (Swift iOS).
- **ov-902** close as cancelled: deleted app (Mac capture guard).
- **ov-905** close as cancelled: deleted app (Android).
- **ov-994** close as cancelled: deleted app (Mac).
- **ov-1431** close as cancelled: deleted app (Mac).
- **ov-1432** close as cancelled: deleted app (Swift iOS). The owner's ask, open and reconnect at once, still applies to the Expo app: re-file under Native apps if wanted.
- **ov-1479** keep: not an app card: the test is the runner's (coding_native_quiesce_tests.rs) and still runs on macOS.
- **ov-889** close as cancelled: superseded by the engine's landing (ov-958): train.sh is gone.
- **ov-903** close as cancelled: superseded by the engine's landing (ov-958); the failing job it resumed was the deleted Android app's.
- **ov-1689** close as cancelled: superseded by ov-1999, which deleted the C ABI.
- **ov-1420** close as cancelled: deleted app (Swift iOS composer).
- **ov-311** close as cancelled: deleted app (native page views on the Mac); no requester.
- **ov-1877** close as done: logged under R-156: a published workflow change needs no review.
- **ov-1912** close as done: logged under R-156: a published workflow change needs no review.
- **ov-1975** close as done: logged under R-156: a published workflow change needs no review.
- **ov-2014** close as done: logged under R-156: a published workflow change needs no review.
