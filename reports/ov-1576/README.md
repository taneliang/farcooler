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
| `a_command_is_held_through_a_registry_being_written` (46180652734) | `compose_held_tests.rs:35`, "never logged COMMAND /init" after 15 s. The stand-in logged START, then MODE idle, working, idle, working, idle, and no PASTE, QUEUED or COMMAND. | **The held teller gave the command up at its first process-read miss.** The five MODE lines have no second writer: `settle_stand_in` drives one working/idle cycle at startup and the test drives the second. The gate's `ps` read (`proven_agent`, a 500 ms deadline then) came back `process_unreadable` on the loaded runner. `STILL_HELD` did not list it, so `tell_held_once` withdrew the command ("The runner couldn't read the agent pane's processes") and nothing was ever pasted. The test then waited its full 15 s on a hold that was already gone. | `process_unreadable` is now retried like a torn registry, for `torn_cap` (10 s), then given up. New test `a_command_is_held_through_a_process_read_that_misses_its_deadline` stalls `ps` for one try (`STALLED_PS`): the command stays held, then types. With the old `held.rs` it fails with "given up at the first miss". |

Not proven from the log alone: the CI job log has only the stand-in's lines, so "a `ps` read missed its deadline" is
the one gate refusal that fits (nothing pasted, held through an idle stand-in) and that the old teller gave up on at
once, shown by the new test. I could not reproduce the CI failure itself (17 runs of the whole held module under 16 busy
loops, none failed). ov-1575's stretched deadlines make the miss rarer; the teller now survives one anyway.

## Evidence

- `soak-after.txt`: the five tests, 50 runs in a row under 8 busy loops (`soak.sh`), host load 16 to 71
  (other work was running on the host): **50 of 50 runs passed, all five tests each**.
- `mutation-all.txt`: each wake removed once; every test fails.

## Second round (review of 20d39966d)

- `process_unreadable` is retried like a torn registry (`held.rs`, ov-1576).
- Mutation for the held test: the old `held.rs` (no `process_unreadable` retry) fails
  `a_command_is_held_through_a_process_read_that_misses_its_deadline` with "given up at the first miss: Not sent:
  “/init”. The runner couldn’t read the agent pane’s processes."

## Third round (review of 9fa622265)

- At `torn_cap`, only a torn registry becomes `unconfirmable`. A process read that kept missing is given up as
  `process_unreadable`, so the pane says "The runner couldn’t read the agent pane’s processes. Check the terminal."
  and not the generic "couldn’t type it". Doc comments on `TORN`, `TORN_FOR`, `STILL_HELD` and `Tellers::torn_since`
  and `torn_for` now say so.
- New test `a_process_read_that_keeps_missing_is_given_up_as_unreadable`: `ps` stalled on every try, `torn_cap`
  900 ms; the hold is given up, nothing is typed, and the rows say the processes couldn’t be read. Against the
  previous `held.rs` it fails: `given up with the wrong reason: ["Not sent: “/init”. The runner couldn’t type it."]`.
- `soak-after.txt` replaced: the five tests plus the two held-teller tests, 50 runs in a row under 8 busy loops;
  1-minute host load 15.1 to 24.3 as the file records: **50 of 50 runs passed, all seven tests each**.
