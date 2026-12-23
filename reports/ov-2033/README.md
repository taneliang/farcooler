# ov-2033: start an agent from its ticket

ov-1923's F2: a ticket with no agent said so on its Terminal tab and offered nothing. The way on was New Terminal, which
asks for a repository and a checkout and ties nothing to the ticket.

**Now.** The Terminal tab offers **Start agent**, with the agent type beside it. It opens the agent in the ticket's
worktree, or in one made and named for the ticket, and its terminal takes the offer's place.

## Acceptance, walked

The built canary client and the workday runner, on the walk of `reports/ov-1923/src/flows-part.mjs`, run as
`--only start`. The agent is the real `claude` against that walk's stand-in model. The walk exits 1 unless all of this
holds on every device.

| Device | Taps from the ticket to its running terminal | Worktree | The ticket's head |
|---|---|---|---|
| phone, 390 × 844 | 2 ([before](shots/phone-1-terminal-tab.png), [after](shots/phone-2-started.png)) | made: `wo-13-keep-the-composer-above-the-keyboard` | Building, Claude Code |
| tablet, 820 × 1180 | 2 | made: `wo-14-say-when-the-runner-was-last-seen` | Building, Claude Code |
| laptop, 1280 × 800 | 2 | the ticket's own: `workday-review` | Building, Claude Code |

- **The ticket shows the agent:** its name is on the head, and Activity has "Agent · runner: Claude Code started."
  ([shot](shots/laptop-activity.png)).
- **The Board row is In progress**, with the running glyph ([shot](shots/laptop-board.png)).
- **New Terminal opened from the ticket** is on the ticket's checkout ([shot](shots/tablet-new-terminal.png)).

"Running" is checked three ways: the runner has `claude` on the pane's screen, the page has drawn it, and the first
`claude` sent its model the ticket's brief.

**The walk's runner had no live output.** A daemon streams a pane through the `farcoolerd` beside its own program, and
`web_workday_runner` runs from Cargo's `examples/`, which has none. Terminals there showed their opening picture and
never changed, so a new agent's stayed blank. The walk now links one there. A real runner is `farcoolerd` itself.

## Choices

- **A queued ticket moves to In progress** once its agent has started, as it does for a subagent. One past the queue
  stays where it is.
- **The new worktree is recorded on the ticket**, so Changes still works after the agent ends.
- **Starting twice opens one agent.** A ticket that has an agent running answers with that agent.
- **A board with a published workflow** refuses an agent put on a ticket by hand. There Start agent is off and says
  "This workspace's workflow starts the agents on its tickets." The runner says so in `Workspace.workflow_starts_agents`.
- **The runner writes the "started" note**, so an agent started for a ticket from the CLI or another client shows too.

**The whole walk** was run once too. Its flow 5 now starts the agent from the ticket and passes. Two other steps end in
dead ends, neither from this change. "A split opened and closed" looks for the split pane that ov-1760 retired, and the
steps after it miss what it left behind. "Request changes on laptop" comes more than a minute after its stand-in `codex`
was opened, so Needs you has that ticket as "Hasn't started" and not as a review; `--only review` gets there in time and passes.
