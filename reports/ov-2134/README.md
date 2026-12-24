# ov-2134: a message whose receipt is late is sent again

A message to an engine agent that isn't confirmed is now offered again at the agent's next tool use, at its turn's end,
or at its prompt, until it is confirmed or the turn ends. It keeps one id, so the agent acts on it once.

## Why ov-1464 didn't retry

ov-1464 never says why in so many words. Its commits have only titles, and [its report](../ov-1464/README.md) says what
the fix does: it "records unconfirmed delivery on the ticket, and lets the live build continue". The reasons below are
read from the code it kept and from that report.

- **The queue's rule is at most once.** A message is claimed before it is sent, and a claimed one is never sent again,
  "at most once, then a note saying it couldn't be confirmed" (`crates/store/src/wakes.rs`). The runner couldn't tell a
  message that was lost from one that had arrived, and the agent couldn't tell a repeat from a second order. A retry
  could have made it do the work twice.
- **Its bug was a different one.** The failed write ended the whole build. The report does argue against a retry, but of
  the agent: relaunching one could "repeat a command that already changed the worktree".

## Why this doesn't bring that back

| The risk | Now |
| --- | --- |
| The agent acts twice | Each message carries an id, the same each time. A later try says `sent again: if you already have message <id>, don't act on it twice`. This relies on the agent doing as asked: nothing outside the model can check it. |
| A repeat is sent when none was needed | The hook now writes a receipt as it prints a message. If it closes without one, the message was almost certainly not printed. Only a hook frozen between reading and answering leaves real doubt. |
| A failed write ends the build | It still doesn't. ov-1464's four tests still run, and each build still commits and passes. |
| An agent is relaunched | Never. The message is offered only to the same live turn, which alone delivers its agent's messages. A later step never gets it, and neither does a restarted runner: it writes the "couldn't confirm" note. |
| Text is typed twice | A message typed at the prompt that can't be confirmed isn't typed again, and the ticket says it couldn't be confirmed. What that does to the step is below. |

## When the message typed at the prompt can't be confirmed either

The same busy machine can lose both tries. Typing is confirmed by seeing the text drawn in the box within a second, and
Enter is pressed only then. If it isn't seen, the step's own work decides how it ends:

| The step | How it ends |
| --- | --- |
| A build that has committed everything, or a reviewer that has given its verdict | Finished, with the "couldn't confirm" note. A Claude build with shells still running first gives them their usual time. |
| A build with no commit or with uncommitted changes, or a reviewer with no verdict | Failed, saying why. |

The first version of this change failed the finished build too, so good work would have been retried or sent back. A
message first typed to a finished Claude build after its Stop could already do that before this change. That is fixed too.

## A second loss, fixed by the receipt

Until now "delivered" meant the runner had written the reply to the socket. A hook that gave up just after that left
the message unread, and nothing on the ticket said so. The receipt catches this, and the test's `Unread` case covers it.
A hook CLI from before this change sends no receipt. For it, a written reply still counts as delivered, and only a
failed write is retried.

## What the ticket says

- Confirmed on the first try: nothing, as before.
- Confirmed on a later try: "Delivered to the engine agent, sent again after the first try wasn't confirmed: …"
- The turn ended first: "Couldn't confirm the engine agent got the message: … The step ended first. …"
- Never offered before the turn ended: "Not delivered to the engine agent: …", as before.

## The hook's deadline

It is still 400 ms, and the receipt is inside it: one write that never blocks, whose failure is ignored. The runner's
wait for it, up to a second, is on the runner's side only. While it waits it answers no other hook of that agent, and
each of those still gives up at its own 400 ms.

## Choices made

- **It keeps offering until confirmed**, not just one more time. The title says "once", but the acceptance keeps
  "couldn't confirm" for a turn that ended first, and a second try can be missed like the first.
- **A Codex step isn't settled at a Stop whose message wasn't confirmed.** Before, it was settled there and the message
  was lost. Now the message is typed at the prompt about a second later. If something keeps it from being typed, such as
  a draft in the box, a committed build can wait up to 30 minutes before it ends with the "couldn't confirm" note.

## Tests

No load or soak runs. The two orders are tested with fake hooks and a paused clock, for Claude and Codex.

- `an_unconfirmed_message_is_offered_again_with_its_id_and_acted_on_once`: the first try lost (gone, or unread in the
  socket) and the first try arrived without its receipt, then a tool use or a Stop.
- `a_message_offered_and_unconfirmed_when_the_turn_ends_says_so`
- `a_message_unconfirmed_at_a_committed_codex_builds_stop_is_typed_at_its_prompt`: a whole scripted turn.
- `a_finished_codex_step_stays_finished_when_a_message_typed_after_it_is_not_confirmed`, and the same for `claude`: a
  Stop without a receipt, then a prompt that never draws what is typed. Both agents: a committed build and an
  uncommitted one. Claude also: a committed build beside running shells, and a reviewer with its verdict (agent reviews
  run only on Claude). The message is typed once in each.
- `ov_1464_tool_hook_reply_timeout_does_not_end_the_build`: the real hook CLI misses its 400 ms, and the next one
  delivers the message.
- `a_hook_says_when_it_has_a_message_and_waits_for_nobody_to_hear`: the hook finishes though its receipt is never read.

Not tried with a live Claude or Codex: that the model skips a repeat it already has is asked of it, not measured.
