# The pane runner: one seam, a fake and the real thing

Most of the daemon's slow and flaky tests start real tmux, real processes and
a real native hold to check a rule that has nothing to do with any of them.
[`docs/research/test-architecture.md`](research/test-architecture.md) has the
numbers. This is the seam that lets such a test run without them (ov-1796).

| Piece | Where |
| --- | --- |
| The trait, `PaneRunner` | `crates/daemon/src/pane_runner.rs` |
| `FakeRunner`, all in memory | `crates/daemon/src/pane_runner/fake.rs` |
| A fake step's hold, at its real socket | `crates/daemon/src/pane_runner/fake/hold.rs` |
| A fake program written as one async function | `crates/daemon/src/pane_runner/fake/script.rs` |
| The scripted native agent | `crates/daemon/src/workflow_runtime/coding/scripted_agent.rs` |
| `TmuxRunner`, real tmux and processes | `crates/daemon/src/tmux_runner.rs` |
| The contract suite | `crates/daemon/src/tmux_runner/contract.rs` |
| What its panes run, in shell and in the fake | `crates/daemon/src/tmux_runner/contract/acts.rs` |
| The native engine's real-pane tests | `crates/daemon/src/workflow_runtime/native/coding_native_pane_contract_tests.rs` |

The trait covers three things: pane I/O (open, type, read the screen, resize,
respawn, close), the process table, and freezing, thawing and ending what runs
under a native hold. `TmuxRunner` decides nothing itself. It calls the code the
daemon already uses: `TmuxServer`, `proc_table` and `native_hold`.

## Who runs on it

A native build runs on it (ov-1858). `Exec::pane_runner` gives each step a
`TmuxRunner` on the step's private tmux server, with its holds listening where
its receipts say (`pane_runner::hold_socket`). Everything that reads or types
into the agent's pane goes through it:

- `run_native`: the launch, the output log, the launch barrier.
- The turn's watchers: `engine_stuck::watch` (and the keys
  `engine_question::press` types), `native_control::controlled`,
  `follow_bracketing`, `ClaudeStop::idle`, and `IdlePrompt`, which the watch
  pump uses too.
- Recovery and quiescence: `pane_life`, the log's tail, closing the window.

Callers get their runner from `Runtime` (`Runtime::panes`, `runtime::panes_on`,
`runtime::step_panes`) or as an argument, and don't name `TmuxRunner`: it sits
in the service layer, which the engine and the wake delivery may not use more
than they already do (`scripts/daemon-layers.py`).

A test can hand an `Exec` a runner of its own (`Exec::pane_runner`, a
test-only field), and the native fixtures run every step on the fake (below).
What still talks to tmux or the hold directly:

- The watch view people attach to (`PaneRunner::tmux`, which the fake
  doesn't have, so a fake step has no watch view).
- `native_server_empty`, which needs tmux's word that no server runs. A fake
  step has no server, so it always reads as empty.
- The hold's own socket: its status, pause, stop and end in `native_turn`,
  `native_control` and quiescence, and the landing gate's `yielding`. The fake
  answers there too, so this code runs unchanged on it (ov-1859).

`FakeRunner` is still compiled for tests only, and the process table and
freezing are used only by tests so far.

Three things production code reads from the kernel or from disk, a fake runner
answers instead, through methods that exist only in test builds (ov-1882):

- `in_foreground`: who is in front on a tty, for `IdlePrompt`.
- `turn_over`: whether claude's own session file says its turn is over.
- `dead_hold`: what a killed hold left running.

## Write a test on the fake

Pause tokio's clock, and say what a pane's command does. Nothing is executed:
the command only picks the program.

```rust
#[tokio::test(start_paused = true)]
async fn an_agent_answers() {
    let runner = FakeRunner::new();
    runner.program("claude", || Box::new(|event, os| match event {
        Event::Start => { os.raw(); os.say("> "); os.read(); }
        Event::Input(_) => os.after(Duration::from_secs(30)), // it thinks
        Event::Timer => os.say("done"),
        Event::Signal(_) => {}
    }));
    let pane = runner.open(Open { command: "claude", held: true, /* … */ }).await.unwrap();
    runner.send_bytes(&pane, b"go\r").await.unwrap();
    tokio::time::sleep(Duration::from_secs(30)).await; // takes no real time
    assert!(runner.screen(&pane).await.unwrap().contains("done"));
}
```

- `program` matches one command exactly. `programs` takes a closure over the
  command, for a launch line with ids and prompts in it.
- A program is told of its start, its input, its timer, the signals it
  catches and the end of what it handed off. It acts through `Os`: `say`,
  `read`, `raw`, `after`, `spawn`, `spawn_session`, `vfork`, `kill`, `exit`,
  `away`.
- A command nothing matches exits 127, as a shell's does.
- Nothing runs in the background. Each call plays what fell due since the last
  one, in order, so assert exact times and don't poll.
- A program runs under the runner's lock, so it must never block. `os.away(job)`
  runs a job that does (a hook that waits for the daemon's answer, a
  `git commit`) on a thread of its own, and `Event::Done` says it has finished.
- `script::program(|script| async move { … })` writes a longer program as one
  async function: `script.line().await`, `script.sleep(…).await`,
  `script.away(job).await`, `script.act(|os| …).await`. Await nothing else in
  it. What it returns is its exit code.
- `stall_reads(pid)` makes every read of the process table time out until
  `release_reads(pid)`. That is a busy machine, and a caller must take it for
  "not known", never for "gone".

## Run a native step on the fake

`coding_native::tests::native("pass")` and the fixtures built on it
(`gate_tests::three_gates`, …) run each step whole on
`FakeRunner::for_step`: the pane, the agent's processes and its hold are the
fake's. The hooks, the agent's `git` and the daemon's side of every socket are
real, so these tests run on tokio's real clock.

- The agent is one program, `scripted_agent.rs`. The fixture's mode says what
  its build and its reviews do.
- A test that needs more adds a step in Rust:
  `fake.agents().before("review", step(|agent| async move { … None }))`.
  `Some(code)` ends the agent there. `commits(path, bytes)` changes what a
  build commits.
- The fake's pids are above any the kernel gives out, so `kill(pid, 0)` and
  `ps` can't see them. Ask `fake.gone(pid)` or `fake.agents().state(pid)`.
- The agent takes 50 ms to end once it is asked to (`script::ends_after`), so
  code that goes on before its hold says it has ended is caught.
- A fake hold serves its socket on a thread that also plays its world every
  2 ms. Unlike a plain `FakeRunner`, a step's agent goes on while nobody looks,
  and after the runtime that started it has been dropped.
- A scripted agent that waits to be typed to calls
  `agent.at_prompt(shells)`, which returns what was submitted.
- A pane of the test's own, with an owner written down as `run_native` writes
  one, comes from `coding_native::tests::owned_by`. `kill_hold` kills its hold.
- A test that proves real tmux, a real login shell or what the kernel says
  belongs in `coding_native::pane_contract`. It calls `fake.on_tmux()` before
  it launches, and the same agent then runs as a real process: the test binary,
  started again. Only that module does, and the ignored live Codex probe.

## The contract suite

Two modules make it up, and they are where native step tests start a real tmux
server (other native tests may still ask a server that was never started):
`tmux_runner::contract` for the runner, and `coding_native::pane_contract` for
what only a whole native step on real panes can prove (the launch through a
login shell, tmux's refusals, the stall watch, a landing gate, the watch
listing).

Every test in `contract.rs` runs as `contract::fake::<name>` and as
`contract::tmux::<name>`:

```sh
cargo build -p farcooler-daemon --bins   # the hold is farcoolerd itself
cargo nextest run -p farcooler-daemon --lib tmux_runner::contract
```

- **Only the tmux half fails:** real tmux, the kernel or our code over them
  changed. Find out which, then make the fake do the same.
- **Only the fake half fails:** the fake drifted. Fix the fake.

Two races that real tests used to meet by chance have tests of their own here:

- `a_freeze_settles_a_group_caught_between_vfork_and_exec` (ov-1504). Its real
  half is Linux only, where the race can be built on purpose.
- `a_slow_process_read_is_unread_and_never_a_process_gone` (ov-1540).

## Add to it

Before a test leans on something the fake does, check that a contract test
covers it. If none does, add one: write the function, name it in the
`contract!` list, and give `acts.rs` the behaviour in both forms. Add a method
to the trait only when a module that is moving needs it.

A test that exists to prove tmux, a signal or the hold itself stays on the real
thing.

## What the fake leaves out

- Windows hold one pane each: no splits, layouts or zoom.
- `history` and `tail` return rows as they were wrapped. tmux joins a wrapped
  line.
- `output` is only what the programs write. tmux's fanout also carries its own
  size markers, and the terminal's echo of what is typed.
- 256-color and RGB colors come back as RGB.
- In a raw terminal each call is one read. A real program may get it in pieces.
- A step's hold records what it ended and left as soon as it acts. The real one
  looks on a clock of its own, so a child forked just before it is killed may
  be missing from its record.
- The hold spares nothing. The real one leaves a VM, a compile cache and the
  runner alone.
- Programs the engine starts without a pane, such as a command harness, are not
  in the trait.
