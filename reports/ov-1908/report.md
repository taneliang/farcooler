# ov-1908: a message typed on the phone while the orchestrator was busy

## Cause

The outcome was `unproven`, not `unfamiliar`. Carson's daemon log:

    2026-12-17T21:17:42.958Z terminal.compose outcome="unproven" elapsed_ms=83 client="farcooler-web"

That is 7:17 on the phone, six minutes after the runner restarted (21:11:22Z).

- Carson's tmux is 3.6, which can't report bracketed paste, so the daemon learns it from the pane's output.
- claude writes `ESC[?2004h` only as it starts. A real claude 2.1.352 run wrote it at bytes 13 and 2357 of 6744, and
  never during a turn. A restarted daemon that follows the running claude never sees it.
- The screen had parsed. The gate reads claude's box before it checks paste mode (`proven_tui`), and an unreadable
  box refuses as `unfamiliar`. The screen at 21:17 was not kept. The mid-turn capture
  `crates/core/captures/claude-2.1.352-working-bash-tool-120x40-e.txt` (tool running) parses as Working with an
  empty box.

So every send from any device was refused from the restart until claude was restarted.

## Change

- A claude proven by its process, with its input box drawn, takes a paste where the stream has said nothing. A mode
  the stream says is off is still refused. codex and cursor are unchanged.
- Mid-turn, a box that doesn't read now holds the message (the pane shows it as Queued) instead of refusing it, and
  a held message is no longer given up for one unreadable screen.
- A refused send keeps its words and now has a Retry, in the orchestrator's composer and a ticket's.
- `unproven` has its own sentence; it no longer says the box can't be read.

## Test proof

- `cargo nextest` over answer_wake, composer, captures, words and paste mode: 616 of 617 passed. The failure,
  `outside_the_runner_an_agent_is_still_an_agent`, finds the agent running the tests; it passed when run detached
  from it with `systemd-run`.
- With the fix switched off, both restart tests in `compose_restart_tests.rs` fail, one with the owner's `unproven`
  hold.
- `npm test` passed, and the walk-chat page parts and walk-ticket's ticket-glacier passed. clippy: no warnings.
