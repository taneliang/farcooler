# ov-1904: notifications come again

## Short version

- **What went quiet.** "Orchestrator finished" only ever reached the owner
  through the native apps: pushes to the phone apps (removed by `7373d5fdc`,
  ov-1497) and banners from the Mac app (removed by `9881b3eb0`, ov-1547, Dec 5).
  Web Push, which was to replace them, never sent it: since its first commit
  (`71b0ba9a2`, ov-1470) the relay woke browsers only for a blocked agent, a
  decision, a block and a review. `082d2a90c` (ov-1472) lists finished notices
  as dropped. Nothing in `watch.rs` was switched off.
- **Now.** An orchestrator's finished turn, and each new item in Needs You, wakes
  every browser with Web Push on. Failed sends are tried again, and every
  attempt is logged.
- **Not shown here.** No real device was pushed. The proof runs on one machine,
  up to the point where Apple or Google would take over.
- **To take effect,** the relay, the web app and the runner all need this change.

ov-1896 and Glacier's `protocol/push.ts` are not involved: the first changed how
ended orchestrators look, the second carries a runner's events to an open page.

## What sends

"Dec 1" is the Mac app's banner, plus Web Push where it says so. The phone apps'
source was removed on Nov 27; a copy still installed would have kept getting
pushes. "Now" is Web Push to the owner's browsers and Home Screen app.

| Event | Dec 1 | Before this change | Now | Changed by |
| --- | --- | --- | --- | --- |
| Orchestrator finished its turn | Banner | Nothing | **Yes**, "Orchestrator finished" | `9881b3eb0` removed it; this restores it |
| Another agent finished, no task | Banner | Nothing | No | `9881b3eb0` |
| Agent on a task finished | The task's notice | Nothing for done | No; its review or decision does | `9881b3eb0` |
| Agent asks a question or permission | Banner, Web Push | Web Push | Yes | |
| A turn failed | Banner | Nothing | **Yes**, as a Needs You item | `9881b3eb0`; this |
| Card to Needs Decision, In Review or blocked, moved by an agent | Banner, Web Push | Web Push | Yes | |
| The same, moved by the engine | Nothing | Nothing | **Yes** | this |
| Landing failed, build stuck, process limit: whatever the engine lists in Needs You | Nothing | Nothing | **Yes** | this |
| A board theme asks something | Nothing | Nothing | **Yes** | this |
| New pull request wants review | Web Push | Web Push | Yes | |
| Task done, task filed | Banner | Nothing | No | `9881b3eb0` |
| A command exited with a failure | Banner | Nothing | No | `9881b3eb0` |
| A member's approval or Claude login | That member's app only | The same | The same | Never sent to the owner |
| `farcooler runner connect` | Native push | Web Push | Yes | `959241695` (ov-1612) |

Web Push itself only began to arrive on Dec 4: `00e56339d` (ov-1545, Nov 29)
fixed a setting that stopped every send, and `b75fe5c98` (ov-1607) fixed a topic
Apple refused.

The "No" rows are a choice. The ticket asks for orchestrators and Needs You; the
rest would be one push per agent turn and per card.

**Not sent on purpose:** an item older than the runner's last start, one on a
pane the owner has on screen, one the owner made by moving the card, and a
member's item, which goes to that member. An item that leaves and returns waits
two minutes.

**How many to expect.** The Main orchestrator finishes about 100 turns a day (96
to 106 a day, Dec 12 to 16). Each is a push, as it was in the Mac app. A new one
replaces the last, so they don't pile up, but each alerts.

## The failure at 16:03Z

The log line was one *failure*, not one attempt: a push that worked logged
nothing, so the log could not show how many were sent.

- **Not a wrong URL.** The runner's five-minute heartbeat uses the same address,
  and the logs from Dec 13 to 17 hold only one other failure (a heartbeat, Dec 16
  00:22Z).
- **No sign the relay was down.** The neighbouring heartbeats went through, and
  it answered in 0.3 s when tried later that day.
- **So it was a brief network failure or a timeout** on one request. Which of
  the two can't be recovered: the old line left out the cause. The new one
  prints it.

That push was never sent again. Now:

- No answer, a 5xx or a 429 is tried again after 2 s, 10 s and a minute.
- If all four fail, an error is logged, and the next heartbeat that gets through
  sends whatever in Needs You was never told. An orchestrator finish given up on
  is not sent later.
- A relay that took a push but answered too late gets it twice: a second buzz,
  one banner.

## In the runner's log

```
INFO farcooler_daemon::push: push sent kind="agent" about="done" web="finished" alert=true attempt=1 browsers=1 refused=0
```

`browsers` is how many push services took it. `browsers=0 refused=0` means no
browser on the account has Web Push on. `refused=1` means Apple or Google said
no; the relay's README ("Refused Web Pushes") has the command that shows why. No
`browsers` at all is normal for a notice that wakes nobody.

## On the iPhone

| When | Title | Text | Tapping it opens |
| --- | --- | --- | --- |
| An orchestrator finished | Orchestrator finished | Its turn ended. Open Far Cooler to read it. | Far Cooler |
| Something new in Needs You | Far Cooler | Something needs your attention. | Needs You |

The words are fixed, and name no workspace or task: the relay never shows a
browser what a runner wrote.

To confirm, once all three parts are updated:

1. Open Far Cooler from the Home Screen and check that **Web Push** in the
   account footer is on. Safari's own tabs can't get pushes on iOS.
2. Send the orchestrator a short message and lock the phone.
3. When its turn ends, "Orchestrator finished" should appear.
4. If it doesn't, find that minute's `push sent` line in `farcoolerd.log` and read
   `browsers` and `refused` as above.

## Proof

`push-walk.txt` is the output of `services/relay/test/e2e/push-walk.mjs`. It runs
the runner's real watcher, the real relay under `wrangler dev` with a local
database, and the shipped service worker. Only the sign-in keys, the push
services and the browser around the worker are stand-ins. Two browsers, one on
Apple's service and one on Google's, each got one push for a finished turn and
one for a card the engine moved, and showed the right words. It is not in CI.

| Check | Result |
| --- | --- |
| Runner: watcher, push, Needs You and related tests | 1,231 passed |
| `outside_the_runner_an_agent_is_still_an_agent` | Fails inside an agent session, as ov-1820 and ov-1858 found; passes under `systemd-run --user` |
| Relay: `npm test` | 892 and 45 passed; the three new tests fail on the old relay code |
| Web: `npm test` | 727 and 74 passed |
| clippy for the daemon, relay `tsc`, file-size budget | Pass |

The full workspace suite was not run.

**Not checked:** delivery by Apple or Google, and whether the owner's iPhone is
subscribed on canary now. This machine has no access to the canary database.
