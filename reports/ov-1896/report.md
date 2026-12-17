# ov-1896: stopped orchestrator and agents in Glacier

Gaps 6 and 7 of [ov-1893](../ov-1893.md).

| | Before | After |
| --- | --- | --- |
| Orchestrator exited, failed `stu-9`, exited `stu-7` | [nothing says so](before-ended.png) | [the pane says it and offers Restart or Start New; both builders listed](after-ended.png) |
| No orchestrator | [nothing](before-no-orchestrator.png) | [Start Orchestrator, with the agent picked](after-no-orchestrator.png) |
| A restart the runner refuses | no button | [the sentence under Agents](after-refused.png) |

## What it does

- **The pane** says the orchestrator has ended, failed to start or was lost, and offers Restart (back to its
  conversation) or Start New. With none at all it offers Start Orchestrator. Its thread stays on screen and Send is
  off. When the runner can't say whether it is running, the pane says that and offers neither.
- **The sidebar** lists failed and exited agents last, with their state and Restart. An ended orchestrator's row says
  its state too.
- **Where the runner doesn't allow it** (read-only, or another person's), the button is off and says why.

## Choices

- **The agent picker is Claude Code, Codex and Cursor**, Claude Code first. It doesn't know which are installed; asking
  would cost a host read on every terminal event.
- **Lost agents stay on the lost-terminals line**, and stopped shells aren't listed.
- **One ended orchestrator at most**, and only while none runs, so ov-1778's pile of old rows doesn't come back. Failed
  and exited agents stay listed until they are closed, so a runner with many old ones will have a long tail.
- **A phone has no sidebar**, so it gets the pane's part (Home tab) and finds stopped agents through Search.

## The walk

The `runners` part of `walk-needs-you.mjs` has the new steps, over `fake_daemon` with a `stopped` marker file. On the
unchanged build the older steps passed and the new ones failed:

```
- the sidebar has no stu-9 builder row saying Failed: ["shell 1", ... "shell 12"]
- the sidebar has no stu-7 builder row saying Exited: [...]
- with the orchestrator ended the pane says "Orchestrator\nshell 1 asks ..."
- the exited stu-7 row has no Restart
- the failed stu-9 row has no Restart
- the pane offers no Restart
- with no orchestrator the pane says "Orchestrator\nshell 1 asks ..."
```

It passes with the change.

Some checks come after a button the unchanged build doesn't have. A second build, with Send left on and restarts and
starts never sent, showed those failing too:

```
- Send is on with the orchestrator ended
- restarted never held "stu-7 builder"
- stu-7 still says Exited after its restart
- a refused restart of stu-9 said nothing
- restarted never held "seat"
- the pane still says the orchestrator has ended after its restart
- started never held "codex"
- the pane still says there is no orchestrator after starting one
```

## Also run

The other walks (layout, chat, join, device, ticket, reconnect), their page, dist, daemon and real-runner stages, and
the Glacier budget's counts passed. `walk-reconnect`'s `engines` stage and the ticket walk's `engine` stage weren't run.

The fake runner stands in for the runner's refusals and restarts. No real orchestrator was restarted or started.
