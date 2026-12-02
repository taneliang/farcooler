# ov-1576: answer_wake waits pass every time

Five tests failed once each in the 100 main runs of ov-1539 (group J). Logs: the job logs of the runs in
`reports/ov-1539/failures.md`, read with `gh api .../actions/jobs/<id>/logs`.

## Causes, from the failing logs

| Test (run) | What the log shows | Cause | Fix |
| --- | --- | --- | --- |
| `an_earlier_or_another_prompt_is_not_it` (45745920454) | panics at `cursor_tests.rs:102`, "from before the paste": `cursor_took` returned true | `paste` waited only for the stand-in's `PASTE` log line. The stand-in logs it as it draws, but tmux has the screen later. A read in that gap sees an empty box, and `cursor_took` takes an empty box with no typing for the Enter having sent it. | `paste` waits for the screen to show the text (`screen_with`, 15 s bound) |
| `a_shell_in_the_pane_is_claude_gone` (46047949168) | "waited out the cap: 6.397980334s" against a 6 s assertion and an 8 s cap | A wall-clock assertion on a runner whose scheduling delay alone reached 6.4 s. The notice text already tells the quit path from the cap path. | Cap raised to 60 s, the clock assertion dropped. `waits_over` (15 s bound) can't outlast the cap, and the notice must be `NOT_RUNNING`. |
| `a_persons_message_to_a_busy_codex_goes_by_the_queue` (45568814028) | panics at `queued_tests.rs:33`, queue log empty | One `pump` and an immediate read of the queue log. A pass that ends held (its reads late on a loaded runner) is retried by the daemon on the next tick; the test never retried. | Pump until the queue ran (or a paste shows), 15 s bound |
| `an_answer_is_told_exactly_once_across_a_restart` (45917409495) | panics at `tests.rs:655`, `submitted` is 0, stand-in log idle/working/idle | Two fixed `pump_wakes` calls, then a silent 15 s wait that doesn't pump again. A first pass that held was never retried. | Pump until submitted, 15 s bound |
| `a_command_is_held_through_a_registry_being_written` (46180652734) | `compose_held_tests.rs:35`, "never logged COMMAND /init" after 15 s; stand-in went idle | The held retry loop never typed it. The log doesn't say whether the hold was given up or still held. The panic gave only the stand-in log. | The wait now ends when the hold ends and the failure says if it is still held and the not-sent rows, so a recurrence names the cause. Not proven to be fixed by this alone; it was 0 of 50 failing under load. |

Not claimed: the three process-read-dependent waits (queued, restart, held) also share group A's path
(`pane_ps`, 500 ms). ov-1575 already stretches those deadlines with load; this ticket makes the tests
retry as the daemon does and says nothing about that read.

## Evidence

- `soak-after.txt`: the five tests, 50 runs in a row under 8 busy loops (`soak.sh`), host load 16 to 71
  (other work was running on the host): **50 of 50 runs passed, all five tests each**.
- `mutation-all.txt`: each wake removed once; every test fails.
