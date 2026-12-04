# ov-1628 · Two-hour web soak on build 6547

**The two-hour window has not run. Neither acceptance item is met.** No web page linked to the runner, so the zero drops below says nothing about ov-1623.

## What was measured

Times are UTC. The output is in `soak-output.txt`. It covers the runner's restart on the new build (2026-12-04 04:00:58Z) to 05:21:58Z, which is 1 h 21 min.

| Fact | Value |
| --- | --- |
| Installed app | Far Cooler Canary build 6547, binary dated 03:56Z |
| Runner restarts in the window | 1 (the start of the window) |
| Web sessions connected | 0 |
| Device links begun or ended | 0 |
| Drops | 0, with nothing that could drop |

## What was tried

- At 04:49:59Z, `https://app.canary.farcooler.com/` was opened in a background tab of Google Chrome on this Mac, with the screen unlocked.
- The runner log was checked every 30 s until 05:11:15Z. It showed no web session and no `a device link opened` line.
- Where the tab landed is not known. An AppleScript query for its address timed out. A request without a browser's cookies is sent to sign-in, so the page may be waiting for sign-in or for a runner to be picked. Signing in was not attempted.
- The tab may still be open.

## What is left

1. On this Mac, open the web page, sign in if asked, and open this runner so that it links. The runner log should show `a device link opened`. That line also shows that the deployed web build includes ov-1623, which has not been checked.
2. Leave it open for two hours under normal use.
3. Run `python3 scripts/web-link-soak.py --since <UTC start> --hours 2` and add the output here.
4. If a silent drop is listed, name it with its idle time and file a ticket.

## The script

`scripts/web-link-soak.py` (ov-1518) is not on `origin/main` as of 665143d8f, or on this branch. The run used a copy of the file from commit d99bf91bd, unchanged, outside the tree. Its 11 tests passed. It is left for ov-1518 to land.
