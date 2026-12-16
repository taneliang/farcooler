# ov-1891: old Red and Stalled landings

## What was wrong

All 93 Red and 74 Stalled landings on overnight were engine landing groups, not
stored rows. A failed group stays in the workflow state for good, and `landing`
had no command that could end it. Every one of the 167 held only done or
cancelled tickets. The "Landing, stuck for 36d" lines were three done cards
(ov-1054, ov-1061, ov-1030) left at the `landing` stage.

## What changed

All of it is applied on read. No landing row, line or workflow state is rewritten.

- A Red or Stalled record reads as Dropped, with a reason, when every ticket on
  it is done or cancelled, or a later landing took them all.
- A done or cancelled card at the `landing` stage reads as landed or dropped.
- `farcooler landing close <number|uuid> --reason "..."` closes any other Red or
  Stalled record. It adds a row to `landing_closures` (registry 74), which shows
  in the landing's timeline. It lapses if the landing moves again.
- `landing list` puts landings that are still moving or stuck first.

## Counts on overnight

"Before" is the running canary. "After" is this branch's store reading a copy of
the same database on Dec 16.

| | Before | After |
| --- | --- | --- |
| Red landings | 93 (84 older than 7 days) | 0 |
| Stalled landings | 74 (70 older than 7 days) | 0 |
| Tickets "Landing, stuck" older than 7 days | 3 | 0 |

The overnight runner itself changes only once this is deployed. Nothing needs to
be closed by hand then.

## Choices the ticket left open

- A closed record reads as Dropped. Adding a new "closed" state would have meant
  a wire change that older apps can't read.
- Only the orchestrator or a person can close. Agents and reps can't.
- Only Red or Stalled records can be closed. A moving one belongs to the engine.
- "Main is red" never closes by itself, since it describes the branch.

## Not covered

- The engine page (`plan engine`) still lists failed groups from workflow state.
- Other old "stuck" tickets remain (needs you, building, in review). They are not
  landings.

## Checks

`cargo nextest run` over store, cli, client, daemon, protocol, workflow and
daemon-contracts: 6764 of 6767 passed. The other three fail the same way on the
base commit when run under an agent session:
`a_person_takes_a_real_runner_from_prepare_to_ordinary_service`,
`a_caller_detached_under_a_claude_neither_removes_nor_assigns` and
`outside_the_runner_an_agent_is_still_an_agent`. Clippy, `file-size-budget`,
`doc-comment-check`, `copy-lint`, `daemon-layers` and `proto-lint` are clean.
`proto-lint` had no baseline to compare against.
