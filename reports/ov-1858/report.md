# ov-1858: run_native and its watchers run on PaneRunner (test plan 7a)

Split from ov-1852 (owner ruling, Dec 14). Code: `0de4c7a48`. Removal patches:
`4af27636c`. Base `ee92d7dcd`.

## What changed

- **The seam.** `run_native`, `engine_stuck::watch` (and the keys
  `engine_question::press` types), `native_control::controlled`,
  `follow_bracketing`, `ClaudeStop::idle`, `IdlePrompt`, recovery
  (`pane_life`, the log's tail) and quiescence (closing the window) now read
  and type into the agent's pane through a `&dyn PaneRunner`.
  `Exec::pane_runner` hands each step a `TmuxRunner::for_step` on the step's
  private server; a test can hand `Exec` a runner of its own (a test-only
  field). `docs/pane-runner.md` lists who runs on it and what still talks to
  tmux or the hold directly.
- **The trait** gains what the native path used directly: `life_noted`, `pid`,
  `tail` (`capture-pane -J`), `output` (the fanout subscription),
  `close_window`, `nudge`, `reap`, and `tmux()` for the watch view, which only
  real tmux serves. `open` returns `Unopened`, which carries tmux's diagnostic,
  so a refused launch's failure receipt reads as before (ov-1308).
- **Production behaves the same.** `TmuxRunner::for_step` names hold sockets
  with `pane_runner::hold_socket` (the name `native_hold_socket` always had)
  and waits for the hold as `hold_ready` did: 100 asks, a second each, 100 ms
  apart. The hold's own socket (status, pause, end) is untouched; moving it
  onto `freeze`/`thaw`/`end` is item 5b's.
- **FakeRunner's hook channel.** `Os::hook` puts a line on a channel and
  returns at once, so a program run under the runner's lock never blocks on the
  daemon. `deliver_hooks` carries each line to the daemon's hook socket and the
  answer comes back to the program as `Event::Answer`. The fake also gains
  output streams and the new trait methods.
- **Contract suite.** It covers `pid`, `life_noted`, `close_window`, `reap`,
  `tail` and `output` on both runners. Two more tests pin the step runner's
  socket name and its refusal when the hold is missing.

## Local checks (carson, `--test-threads 4`)

`cargo nextest run -p farcooler-daemon --lib` over `pane_runner`,
`tmux_runner`, `engine_stuck`, `engine_question`, `coding_native`,
`native_control`, `native_messages`, `answer_wake`, `paste_mode` and
`gate_tests`: 753 run, 752 pass. The one failure,
`seat_tests::outside_the_runner_an_agent_is_still_an_agent`, is the
environment, as ov-1820 found: inside an engine agent, orphans are adopted by
`farcoolerd-canary`, which has a terminal, so the test's "no terminal" case
can't be set up. The same test binary run under `systemd-run --user` passes it.
This change touches neither `caller_seat` nor the test.

## Removal patches

Each was applied on the head and the guarding tests run, then reverted. The
clean head passed the same 112 tests twice.

| Patch | Rule removed | Red locally |
| --- | --- | --- |
| `launch-drops-tmux-diagnostic.patch` | A refused launch keeps tmux's diagnostic (ov-1308), now carried by `Unopened` | `coding_native::tests::ov_1308_window_refusal_fails_with_tmux_reason` (once, also `contract::tmux::output_is_what_the_program_writes_until_its_pane_closes`: that was the load flake fixed in `2d403deb7`, below) |
| `quiesce-leaves-window-open.patch` | Quiescence closes the ended owner's window through the runner | `contract::tmux::a_window_is_closed_by_its_panes_terminal` |

The quiesce tests stay green under the second patch: `close_native` also
accepts a pane tmux reports gone, which is how an owner that already exited is
closed. The contract test is the one that pins `close_window` itself.

## Tests added for the changed lines

The first full proof (run 49407693211) caught 55 of the head's mutants in the
changed lines and missed 18, and its shards ran out of time before 24 more. Most
missed lines were ones the refactor touched in code nothing tested before
(`run_native`'s launch wait, quiescence of an owner without a hold, the
question answer, the old-tmux bracketed-paste path). The next run (49419162737,
on `f6c9b584e`) caught every mutant it reached: 87 caught, 30 unviable, none
missed; one shard hit its 45-minute cap with 4 left. I checked those 4 by hand
(apply the mutant, run `answer_wake` and `native_messages`): `IdlePrompt::of`
returning nothing survived all 482 tests, so it got a test; `read`'s `||` and
`submit` were caught; `bracketed` → `Some(true)` is the bracketing test's. The
`answer`, `bytes` and `of` kills below were also confirmed by hand.

| Test | What it pins | Mutants it kills |
| --- | --- | --- |
| `engine_question::tests::an_answer_is_read_off_the_pane_and_pressed_into_it` | `answer` reads the question off a real pane, presses the keys, names the option; no question box is refused | `answer` → `Ok("")`, `Ok("xyzzy")` |
| `engine_question::tests::a_key_that_is_not_whole_hex_bytes_is_refused` | an odd-length key is refused, not read past its end | `bytes` `\|\|` → `&&` |
| `paste_mode::tests::on_a_tmux_that_cannot_report_a_pane_is_followed_without_asking_again` | the below-3.7 answer stands (FakeRunner) | `follow`'s arm `2` deleted |
| `tmux_runner::contract::a_held_agent_that_ends_before_its_hold_answers_is_opened` | outside a step, an exit left beside the socket is the hold's answer | guard → `false`, `!` deleted |
| `tmux_runner::contract::a_steps_launch_takes_only_its_holds_ready` | a step waits out an earlier attempt's exit and any word but `ready` | guard → `true`, `&&` → `\|\|`, `word == "ready"` → `true` |
| `tmux_runner::contract::a_nudge_runs_a_job_on_the_runners_server` | `nudge` runs one `run-shell`; `tmux()` is the runner's server | `nudge` → `()`, `tmux` → `None` |
| `coding_native::quiesce_order_tests::an_owner_without_a_hold_is_closed_only_once_its_pane_is_dead_and_its_tty_empty` | dead and empty: closed; dead and busy: left and refused; vanished and busy: refused at once (FakeRunner, real ttys) | the `Gone` arm deleted, `!busy` → `true`/`false`, `!` deleted |
| `coding_native::quiesce_order_tests::every_tenth_look_nudges_tmux` | the nudge cadence, now `nudge_due` | `%` → `/`, `+`; `==` → `!=` |
| `coding_native::tests::a_build_stopped_at_a_first_run_prompt_fails_by_the_prompts_name` | a stalled build at the trust prompt fails by its name (new fixture mode `first-run`) | `first_run_reason` → `None` |
| `coding_native::tests::a_dropped_native_run_takes_its_server_with_it` | dropping the run reaps its server and agent | `Host::drop` → `()` |
| `answer_wake::engine::tests::below_tmux_3_7_bracketed_paste_is_what_the_followed_program_asked_for` | below tmux 3.7 (`FakeRunner::as_tmux_below_3_7`), the follower decides, per run | `follow_bracketing` → `()`, `bracketed` → `None`/`Some(true)`/`Some(false)`, `==` → `!=` |
| `answer_wake::engine::tests::an_idle_agent_in_front_on_its_tty_is_found_and_takes_a_message` | `IdlePrompt::of` finds the stand-in claude, not as codex, and submits through it | `of` → `Ok(None)` (482 tests passed without it) |

Two code changes keep behaviour and make a line testable:
- `quiesce_native_owner`'s `round % 10 == 9` is now `nudge_due(round)`, unit
  tested. It nudges on the same rounds.
- `run_native` finds its pane by `(terminal, pane id)` as one tuple. An `&&`
  there could only be told from `||` by two panes of one terminal on a step's
  private server, which tmux never makes; the tuple's `!=` mutant is caught by
  every native test.

## The output contract test was flaky (`2d403deb7`)

Under parallel load, the tmux half of
`contract::tmux::output_is_what_the_program_writes_until_its_pane_closes`
read an empty stream in about 3 of 10 loaded runs. The fanout's `connect`
returns before the fanout has accepted and subscribed the reader
(`fanout.rs` `serve_on`), so a line the pane says in that moment isn't in the
stream. Production has always been this way: `run_native` attaches before it
releases the launch barrier. The test now says the line again until the stream
carries it, and `PaneRunner::output`'s doc states the gap. 8 loaded runs of the
contract set passed after.

## Section 6 proof

Run on GitHub with `scripts/test-proof.py` (docs/test-proof.md), on the
head `d77e0056d` with every commit above; nothing ran mutants or coverage on
carson. Run: https://github.com/taneliang/farcooler/actions/runs/49430708595

- **Files:** every non-test source file the change edits, apart from three:
  `effect_runner.rs`, where `capture` takes any `AsyncRead` in place of a
  `UnixStream` (a signature-only change: its body is unchanged, and the fake's
  output streams need it); `lib.rs`, where the two modules' `#[cfg(test)]`
  becomes `#[cfg_attr(not(test), allow(dead_code))]`; and `pane_runner/fake.rs`,
  which is test support. Coverage covers the whole `farcooler-daemon` package.
- **Test arguments:** the seam's modules (`pane_runner`, `tmux_runner`,
  `engine_stuck`, `engine_question`, `coding_native`, `native_control`,
  `native_messages`, `answer_wake`, `paste`). Six named slow end-to-end
  native tests are skipped so each shard fits in its 45 minutes. One of
  them, `native_claude_build_reaches_its_turn_with_a_new_build_folder`, is
  `#[ignore]` (live agents only) and wouldn't run anyway; the rest still run
  in CI's suite.
- **Fix replay:** the two removal patches above.

**Result.** Every part ran.
- **Mutants:** every viable mutant in the changed lines was caught: 91
  caught, 30 unviable, none missed or timed out, across all 7 shards.
- **Fix replay:** both removal patches went red.
- **Coverage:** every named file covers at least the same share of its
  changed lines as base, except one row. The table's verdict says "does not
  hold" for two reasons, and neither is a production line the change leaves
  untested:

- **`answer_wake/engine.rs`, changed lines 73/76.** The 3 uncovered lines
  are in the file's `#[cfg(test)]` module, which the new tests added:
  - line 293, the scripted program's `_ => {}` for events it ignores;
  - lines 407 and 415, retry sleeps in
    `an_idle_agent_in_front_on_its_tty_is_found_and_takes_a_message` that
    don't run when the first look already succeeds.

  Every production line this change touches in the file is covered.
- **Four lost lines, all reached by timing.**
  - `fanout.rs:287-288`: a size read that finds its pane already gone.
  - `compose/pending.rs:436`: `agent_gone` when the agent can't be read for
    a reason other than an unreadable process.
  - `answer_wake/engine.rs:484`: a test hook host's `{}` reply. It runs only
    when `context_reply` declines a line, and the test can finish before
    such a line arrives.

  This change touches neither `fanout.rs` nor `pending.rs`. Base reached
  their lines through how its tests happened to time a pane's close, which
  the seam's tests now do differently. I accept the losses for that reason,
  as ov-1852 did for `native_hold.rs:615`.

The runs before this one, on earlier heads, are in "Tests added for the
changed lines" above. Proof branches were deleted after the table was
downloaded.

Base `ee92d7dcd`, head `d77e0056d`. `cargo test` arguments: `-- pane_runner tmux_runner engine_stuck engine_question coding_native native_control native_messages answer_wake paste --skip accepted_native_claude_delivers_message_and_acceptance_before_turn_ends --skip ov_1464_ --skip native_claude_build_reaches_its_turn_with_a_new_build_folder --skip ov_1647_ --skip ov_1702_ --skip workflow_native_steering_continues_the_same_codex_and_claude_session_before_settlement`. 7 mutant shards. Run: https://github.com/taneliang/farcooler/actions/runs/49430708595

### Mutants in the changed lines

Head only, every mutant of the lines `git diff base head` touches in each file, and each must be caught; a timeout counts as caught. cargo-mutants: `--in-diff --in-place --sharding=round-robin --shard k/n`, nextest `--fail-fast`.

| File | Caught | Timed out | Missed | Unviable | Holds |
|---|---|---|---|---|---|
| `crates/daemon/src/engine_question.rs` | 13 | 0 | 0 | 0 | yes |
| `crates/daemon/src/engine_stuck.rs` | 0 | 0 | 0 | 1 | yes |
| `crates/daemon/src/pane_runner.rs` | 2 | 0 | 0 | 2 | yes |
| `crates/daemon/src/paste_mode.rs` | 3 | 0 | 0 | 0 | yes |
| `crates/daemon/src/service.rs` | 1 | 0 | 0 | 0 | yes |
| `crates/daemon/src/tmux_runner.rs` | 17 | 0 | 0 | 6 | yes |
| `crates/daemon/src/watch/answer_wake/engine.rs` | 16 | 0 | 0 | 5 | yes |
| `crates/daemon/src/workflow_runtime.rs` | 0 | 0 | 0 | 1 | yes |
| `crates/daemon/src/workflow_runtime/coding_native.rs` | 22 | 0 | 0 | 9 | yes |
| `crates/daemon/src/workflow_runtime/coding_native_quiesce.rs` | 11 | 0 | 0 | 0 | yes |
| `crates/daemon/src/workflow_runtime/native_control.rs` | 0 | 0 | 0 | 4 | yes |
| `crates/daemon/src/workflow_runtime/native_messages.rs` | 6 | 0 | 0 | 1 | yes |
| `crates/daemon/src/workflow_runtime/service_owner.rs` | 0 | 0 | 0 | 1 | yes |

### Coverage

`cargo llvm-cov` over the same packages and arguments. Changed lines: of the lines the diff changes in a named file, those llvm-cov measures, covered on base (the lines it removes) and on head (the lines it adds); head's share must not be lower. Lost: a covered line of base that is unchanged on head and not covered there.

| File | Changed lines covered, base | Changed lines covered, head | Base covered | Head covered | Unchanged lines lost |
|---|---|---|---|---|---|
| `crates/daemon/src/engine_question.rs` | 4/5 | 14/15 | 86 | 102 | 0 |
| `crates/daemon/src/engine_stuck.rs` | 3/3 | 3/3 | 304 | 304 | 0 |
| `crates/daemon/src/fanout.rs` | - | - | 248 | 246 | 2 (lines 287, 288 on head) |
| `crates/daemon/src/foreground.rs` | - | - | 209 | 210 | 0 |
| `crates/daemon/src/pane_runner.rs` | 0/0 | 9/12 | absent | 9 | 0 |
| `crates/daemon/src/pane_runner/fake.rs` | - | - | 437 | 511 | 0 |
| `crates/daemon/src/paste_mode.rs` | 6/6 | 20/20 | 287 | 301 | 0 |
| `crates/daemon/src/service.rs` | 1/1 | 3/3 | 1307 | 1309 | 0 |
| `crates/daemon/src/tmux_runner.rs` | 4/4 | 22/22 | 48 | 66 | 0 |
| `crates/daemon/src/tmux_runner/contract.rs` | - | - | 522 | 680 | 0 |
| `crates/daemon/src/watch/answer_wake/compose/pending.rs` | - | - | 338 | 337 | 1 (lines 436 on head) |
| `crates/daemon/src/watch/answer_wake/engine.rs` | 20/20 | 73/76 **lower** | 420 | 472 | 1 (lines 484 on head) |
| `crates/daemon/src/workflow_runtime.rs` | 1/1 | 1/1 | 585 | 585 | 0 |
| `crates/daemon/src/workflow_runtime/coding_native.rs` | 40/42 | 47/47 | 638 | 645 | 0 |
| `crates/daemon/src/workflow_runtime/coding_native_quiesce.rs` | 6/8 | 9/9 | 179 | 184 | 0 |
| `crates/daemon/src/workflow_runtime/native_control.rs` | 7/7 | 10/10 | 170 | 173 | 0 |
| `crates/daemon/src/workflow_runtime/native_messages.rs` | 10/10 | 8/8 | 272 | 270 | 0 |
| `crates/daemon/src/workflow_runtime/service_owner.rs` | 1/1 | 1/1 | 179 | 179 | 0 |

328 other files have the same covered-line count and lose no line.

Lost in `crates/daemon/src/fanout.rs`:

- head line 287 (base 287): `*pid = None;`
- head line 288 (base 288): `return None;`

Lost in `crates/daemon/src/watch/answer_wake/compose/pending.rs`:

- head line 436 (base 436): `Err(_) => true,`

Lost in `crates/daemon/src/watch/answer_wake/engine.rs`:

- head line 484 (base 406): `stream.get_mut().write_all(b"{}\n").await.unwrap();`

### Fix replay

Each fix taken out of head (its non-test files reverted, or a removal patch written on head applied), then `cargo test` run. It must go red.

| Fix | Taken out by | Files | Result |
|---|---|---|---|
| `launch-drops-tmux-diagnostic.patch` | removal patch | 1 | red |
| `quiesce-leaves-window-open.patch` | removal patch | 1 | red |

### Verdict

**Does not hold, or not shown**: see the rows above marked no, lower, lost or not red, and any missing part.

