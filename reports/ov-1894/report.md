# ov-1894: Glacier rows open what they name

Gaps 1, 2 and 12 of [ov-1893](../ov-1893.md).

| | Before | After |
| --- | --- | --- |
| Asking agent in the sidebar, from the Board | [error](before-agent-ask-from-board.png) | [its ask on Needs you](after-agent-ask-from-board.png) |
| The same, from Needs you | [nothing](before-agent-ask-from-needs.png) | [its ask opens](after-agent-ask-from-needs.png) |
| Ready for review on Needs you | [no button](before-review-item.png) | [Review Changes](after-review-item.png), which opens [the changes](after-review-changes.png) |
| Phone, Landings | [Home lit](before-phone-landings.png) | [Landings lit](after-phone-landings.png) |

The Engine error in the phone shots is the fake runner, which can't serve a workflow.

## Choices

- **An agent's ask is its item on Needs you.** It is where every ask can be answered, on any width. The pane's
  "stu-12 asks" line does the same.
- **A plain shell still opens its terminal**, even with an ask. Its row isn't drawn as asking.
- **Review Changes shows only where it can work**: the front runner, at Control, with a worktree. It opens the old
  ticket page's Changes view. Items on runners behind the one in front have no button.
- **The phone's tab follows the sidebar on Landings only.** A terminal's page still lights Home, as before.

## The walk

The `runners` part of `walk-needs-you.mjs` has the new steps, over `fake_daemon` with a `rows` marker file. On the
unfixed build it failed with:

```
- an asking agent clicked from the Board drew "... No ticket on this runner has the key in this link."
- an asking agent clicked from Needs you drew "Needs you ... Ready for review"
- a Ready for review item has no button to its changes
- on the phone's Landings the lit tabs are ["Home"]
```

It passes with the fix.

One older assertion changed. The frame check's palette step picks an asking agent, so it now expects Needs you where
it expected the ticket.
