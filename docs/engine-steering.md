# Steering engine agents

`farcooler message <key> "<direction>"` reaches the native Codex or Claude agent
working the ticket's current build, review, or agent gate. It queues the message
on the ticket. Codex and Claude receive it at their next supported `PreToolUse`
hook: that tool is refused with the direction as its reason, so the agent can
change course before running it. This does not interrupt a tool already
executing. Both also receive a continuation in the same session at Stop if they
reach it without another supported tool call, before the step settles. Explicit
messages to a running native engine agent work even when the workspace has
`wake_on_answer` disabled. That preference still controls automatic answer wakes
and message delivery into ordinary panes.

Native Claude settings and Codex hooks must include the installed all-tools
gating `PreToolUse` registration targeting this runtime's private host.
Lifecycle-only settings,
disabled hooks, and altered tool gates are refused when the configuration opens
and before a native step launches. Other user hooks may coexist with that entry.
Existing Codex workflow pins must be updated to the engine hook file containing
this registration. The engine also passes the pinned Codex hooks through a
per-launch `--config` override, so delivery does not depend on discovery of the
worktree's project layer. Codex must trust the updated hooks as it does other hooks.
Tool-boundary delivery was verified with Codex CLI 0.167.2. Codex does not fire
this hook for hosted tools or for `write_stdin` on an existing shell command.
`codex queue` starts a later turn and is not the engine steering route.
See [Codex hook coverage](https://learn.chatgpt.com/docs/hooks#tool-coverage).

Message admission and the final Stop queue check share a lock. Direction accepted
before that check extends the session; messages after the final check are
rejected even while the agent row remains visible during capture and quiescence.

A hook waits at most 400 ms for the runner. On a busy machine it can give up with
the message unread, so a hook that is handed one writes a receipt back as it
prints it (ov-2134). The runner waits up to a second for that receipt; the
agent doesn't wait for it. Without one, the message stays queued and is offered
again at the agent's next tool use, at its turn's end, or at its prompt, until it
is confirmed. Every message carries an id (`message 1a2b3c4d`), the same each
time. A later try also says `sent again` and asks the agent not to act twice on
an id it already has. The ticket then notes that it was delivered on a later
try, or, if the step ended first, that it couldn't be confirmed. A Codex step
isn't settled at a Stop whose message wasn't confirmed: the message is typed at
its prompt. If that can't be confirmed either, it isn't typed again: a build that has
committed, or a reviewer that has given its verdict, still ends as finished, and any
other step fails. A hook CLI from before ov-2134 sends no receipt, and for it a reply
that could be written counts as delivered.

If the step times out, stops, or otherwise exits with direction still queued,
the ticket records the undelivered message and asks the sender to send it again
to the current agent. Messages stay bound to that step's terminal identity;
they never move silently to a replacement step.

An agent whose turn is over sits at its prompt, with no hook to come. The engine
types the message there within a minute, once it has proved the prompt idle and
its box empty. That doesn't depend on the agent's hooks, so it still works when
the agent runs an older release's hook CLI than the runner. Claude's `hook wait`
mailbox under `workflow/mailbox` is not used for engine agents and stays empty.

`message` answers with what became of the message:

- `delivered`: the agent has it.
- `queued`: the agent is working and takes it at its next step.
- `not delivered … yet`: something is in the way, such as a draft in the box or
  a question on the screen, or Claude's prompt is up but its turn can't be
  confirmed over. The message is kept and goes in if that clears.
- `not delivered`: the step ended first, or ended before the engine could confirm
  the agent got it. It isn't tried again in a later step.

The last two make the command fail, with `--json` too, which still prints its
JSON. There, `delivery` says `delivered`,
`queued`, `waiting` or `failed`, and `detail` says why. The command waits up to 45
seconds to find out when the agent is at its prompt, and answers at once when it
is working.
Shared builds and group gates are reachable through each ticket they work.

Engine agents appear in `farcooler agent list` and the plan's agent rows with
their tickets. `farcooler agent stop <key>` stops the current native agent and
lets the engine settle the interrupted step. It does not cancel the ticket.

To suspend work temporarily, name the workspace (its name, task prefix or ID) and the ticket key:

```sh
farcooler workflow pause <workspace> <key>
farcooler workflow resume <workspace> <key>
```

Pause suspends the current native process tree, its step timeout, and its quiet
periods. Resume continues the same processes and session in the same run. These
commands control a live native agent step; they do not pause CI, shell checks,
or landing. A daemon shutdown still uses the engine's existing interruption and
recovery rules. Stopping a paused agent works without resuming it first.

The workspace's owner, lead, maintainer, or orchestrator can steer its run.
Builders and reps cannot pause or stop another engine agent. Watching remains
read-only and retains its existing access rules.

An answer note is still recorded as an answer. The human CLI explains how to
send the running engine agent a message directing it to read that note. This
also works for direction too long to fit in a message:

```sh
farcooler task note <key> --kind answer --body "<full direction>"
farcooler message <key> "Read the answer note just added to this ticket"
```

Steering changes neither workflow progression nor the engine's ownership of
landing.

## When a provider is down

An agent's turn that ends because its provider was overloaded, returned a 5xx, cut
its answer short or could not be reached says nothing about the work (ov-1686). The
step spends no attempt. It waits a minute, then starts again in the same worktree.
Each outage in a row doubles the wait, up to 15 minutes, for as long as the provider
is down. The card stays in its column and reads "Waiting on the provider".

`workflow retry` and `workflow model` start a waiting step at once, even with every
attempt and retry spent. A step that a person approved keeps its approval through the
wait, but a different model needs a new one. They also restart a run that an earlier engine failed on an
outage. Real failures before and after an outage still count towards the step's limit.

This is read from Claude's `StopFailure` hook. Codex and Cursor report no failed turn
through their hooks, so an outage there isn't recognized.

## When a provider is at its limit

An agent at its provider's usage or rate limit fails its step at once, with the
reason `usage limit until <time> (Codex)` or `(Claude)`. No attempt is spent, and
the retry that follows is free. Codex is read from its own error line on the
pane, and only while the latest state it reports to its terminal (OSC 7501), if it
reports one, is an error. Claude is read from its `StopFailure` hook. An error
state with some other message isn't called a limit.

Needs You lists one item for each provider in each workspace, naming every ticket
it stopped. Those tickets don't also ask for a decision of their own. A question
somebody asked on one still shows.

**A stopped run starts again by itself** (ov-2052). When it stops, the runner
reads the stated time in the zone it names, or in the machine's own if it names
none. The step is retried about a minute after that time, and at least four
minutes after it stopped. It keeps its worktree and the reviews it had passed,
and waits for a build slot like any other step. If it meets the limit again, it
waits for the new time. No retry is spent. If the time can't be read, the run
stays stopped until someone retries it, and its card and the Needs You item say
so. A run stopped before the runner had this also waits for someone.

A landing group whose agent review meets the limit waits at that step with its
tickets still in it, and goes on from there in the same way. Other groups can
land while it waits. If the time can't be read, `workflow retry` with the
group's id starts it again.

The owner's browsers are woken once when a provider's limit stops work and once
when work resumes, however many tickets and boards it stopped. "Work resumed" is
sent two minutes after the restart, and only if a restarted run hasn't met the
limit again. Like a landing, it goes only to a browser with a notice key. A
relay older than ov-2052 doesn't send it.

To move a queued, failed or running ticket to another model:

```sh
farcooler workflow model <workspace> <key> claude:opus
```

The model must be one the step lists in the workflow's `models`. The command
moves the step the run is at, or the build before it; `--step` names another. A
running agent of that step is stopped first, and the step starts again on the new
model in the same worktree, uncommitted work included. A failed run runs again,
as `workflow retry` would run it.

A ticket still waiting to start, such as one the start policy has queued, takes
the same command. Nothing starts: the pick is kept on the ticket, checked against
the published workflow's list for its first build step (or `--step`), and its run
uses it instead of the start policy's rotation. `workflow start --model` still
names a different one.

A workflow can also name a fallback for a step, one of the models it lists:

```json
"models": { "build": ["codex:gpt-5.5", "claude:sonnet"] },
"fallbacks": { "build": "claude:sonnet" }
```

When the step's agent is at its limit and the fallback runs on another provider,
the step starts again on the fallback and the ticket says so. Each ticket reaches
the limit once before it moves. If the fallback is at its limit too, the step
fails. Without `fallbacks`, nothing changes models by itself.

## A run its reviews keep sending back

When an agent review asks for changes, the ticket's other agent reviews still
judge the same commit (ov-2054). The ticket then goes back to its build once,
with one list grouped by reviewer, and that is one review round and one of the
first rejecting review's send-backs, however many reviews rejected it. Until
then its card names who has asked for changes. Only the reviews its files route
it to run, and the round ends before anything that isn't one of them: a check, a
person's review or the landing. A review that fails without a verdict doesn't
hold the others' findings back.

Files a rejecting reviewer left uncommitted don't stop the reviews after it. In
the engine's own worktree they are removed before the next step. In a named
worktree they may be a person's, so they stay, and each later reviewer is told
to judge the commit alone.

A reviewer whose verdict carries `--broken true` says the change doesn't work at
all, and the ticket goes back at once. A `send-back` during a round (when a
review has stopped for a person) takes the findings so far with it.

Each such round, or "changes requested" from a person's gate, counts. The third on a
run stops it at that review instead of sending it back again (ov-1978), and so
does a gate's send-back limit if it comes first (ov-2029). Its line reads
`Waiting for a re-scope:`, with the open items the last review named. Retry is
refused there, since it would only send the run round the same loop again, and
so are `send-back`, `start` and a move to another model. Only a re-brief or a split restarts it:

```sh
farcooler workflow rescope <workspace> <key>           # re-brief
farcooler workflow rescope <workspace> <key> --split   # narrow it to the open items
```

A rescope sends the run back to its build in the same worktree and branch,
with a fresh agent, and puts the open items in the ticket's acceptance: a
re-brief adds them to the lines it had, and a split replaces them, keeping the
old lines in a decision note. Either way the run's rounds count from none
again. A model can be changed once the rescoped build is running.

A review with no route back to a build restarts at the nearest build before it,
as a `send-back` does. If there is no such build, or a landing step lies between
them, the run never waits for a re-scope: it fails plainly and takes a retry. A
split is refused when the last review wrote no open items, since it would leave
the ticket no acceptance; a re-brief is taken there.

The Landings page shows each ticket's review rounds, and `farcooler report`
lists the tickets whose reviews requested changes three times or more in its
period: compare `--since 14d` with `--since 28d --until 14d`.

## A stalled build

A native agent that prints nothing and uses next to no CPU (under 2% of one core)
for ten minutes is listed in Needs You as stalled, with the last lines of its
terminal, and its ticket reads `Stalled`. Nothing is stopped: watch it, message
it, stop it, or move it. Time a landing check holds it paused doesn't count.

## A review that waits on a command it left running

Claude can end its turn beside a command it put in the background, and starts
another turn when the command exits. A review step waits for that, but not
forever (ov-2127). When a reviewer has sat at its prompt for 90 seconds beside a
background command, with no verdict recorded, the engine asks it once to finish.
After that, ten minutes with nothing happening end the step: the engine stops
what the reviewer left, and nothing else. A verdict recorded by then counts.
Without one the step fails, and its reason names the commands.

"Nothing happening" means no hook from the reviewer, and next to no CPU (under 2%
of one core) used by what it left, counting its child processes that have already
exited. A command that keeps working is left alone up
to the step's time limit, and so is everything while the reviewer's turn is still
running. A command that only waits, on the network or on another program, uses no
CPU, so it counts as doing nothing.
