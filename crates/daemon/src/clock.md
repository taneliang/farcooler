# Testing a timing rule with `Clock`

`clock.rs` is how a daemon timer reads time. `yielding.rs` and
`yielding/tests.rs` are the worked example.

## Move a module onto it

1. Give the type that owns the timers a `clock: Arc<dyn Clock>` field, set to
   `crate::clock::system()` by every production constructor.
2. Replace every `Instant::now()` with `clock.now()`, `at.elapsed()` with
   `clock.now().duration_since(at)`, and `tokio::time::sleep(d)` with
   `clock.sleep(d)`. A task you spawn takes its own clone of the `Arc`.
3. Add a `#[cfg(test)]` method that swaps the clock on a fresh instance, as
   `Yielding::on_clock` does. Leave the default on the system clock, so other
   modules' tests don't change.
4. Add the module to a layer that may use `process`, where `clock` lives
   (`scripts/daemon-layers.json`). For `board` or `watch`, allow the edge
   there first.

The watcher's own is `Watcher::on_clock`, which the composed messages' waits
run on; `watch/answer_wake/compose_clock.rs` drives them.

## Write the test

```rust
let clock = TestClock::new();
let y = Yielding::default().on_clock(&clock);
let child = builder(); // a real process group, as the yielding tests make one
let guard = y.builder(group(&child));
let gate = y.gate();
took_hold(&clock, &guard).await; // a first stop can miss; see the retry note below
clock.advance(Duration::from_millis(300));
assert_eq!(guard.held(), (Duration::from_millis(300), true)); // exactly
```

- Assert exact durations, never a range. Spell them as literals, not the
  module's constants, so a changed constant fails the test.
- To test a limit, advance to just short of it, check nothing happened, then
  advance the rest.
- For a future that sleeps inside, pin it and poll it with
  `select! { biased; r = &mut it => …, _ = clock.asleep(d) => … }`. See
  `a_gate_gives_up_on_a_stop_that_has_not_settled_after_two_seconds`.
- A retry loop that sleeps on the clock never retries unless the clock moves. If
  the work behind it can fail on a busy machine, advance while you wait, as
  `admitted` does. A plain `.await` on it can hang forever.
- With the clock standing still, a bounded number of retries passes in
  milliseconds, however slow the host. Before advancing to the next retry, wait
  for whatever made the last one fail, as `latch_free` does. Where you can't
  tell what that will be, give each retry as long in real time as production
  does, as `next_retry` does.
- For a spawned loop, call `asleep` before and after `advance`, as `sweep` in
  the yielding tests does.
- To wait for a real process, file or socket, poll for the condition with a
  generous real-time hang guard. Never sleep a fixed time, and never assert how
  long something took.

## What it doesn't cover

- Socket read timeouts and other I/O waits stay on the real clock.
- A time compared with another process's stamp, such as a heavy-job ticket's
  name, stays on `SystemTime`. A test writes the stamp it needs.

## Why not tokio's paused time

Paused time jumps forward whenever the runtime is idle. A test that waits on a
real process or socket is idle, so a timeout can run out before the real work
answers. `TestClock` moves only when told to. A module with no real I/O in its
tests can still use `#[tokio::test(start_paused = true)]` with no seam at all.
