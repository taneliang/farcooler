# Test proof: ov-1851-in-diff

Base `e21f6bc66`, head `96d85482d`. `cargo test` arguments: `-- answer_wake::tests::compose`. 5 mutant shards. Run: https://github.com/taneliang/farcooler/actions/runs/49338533034

## Mutants in the changed lines

Head only, every mutant of the lines `git diff base head` touches in each file, and each must be caught; a timeout counts as caught. cargo-mutants: `--in-diff --in-place --sharding=round-robin --shard k/n`, nextest `--fail-fast`.

| File | Caught | Timed out | Missed | Unviable | Holds |
|---|---|---|---|---|---|
| `crates/daemon/src/watch/answer_wake/compose.rs` | 0 | 0 | 0 | 1 | yes |
| `crates/daemon/src/watch/answer_wake/compose/held.rs` | 2 | 0 | 0 | 0 | yes |
| `crates/daemon/src/watch/answer_wake/compose/pending.rs` | 28 | 0 | 6 | 3 | **no** |
| `crates/daemon/src/watch/answer_wake/compose/codex.rs` | 0 | 0 | 0 | 0 | yes |

Missed in `crates/daemon/src/watch/answer_wake/compose/pending.rs`:

- `crates/daemon/src/watch/answer_wake/compose/pending.rs:335: replace match guard more_time() with false in Watcher::wait_resumed`
- `crates/daemon/src/watch/answer_wake/compose/pending.rs:335: replace match guard more_time() with true in Watcher::wait_resumed`
- `crates/daemon/src/watch/answer_wake/compose/pending.rs:351: replace match guard more_time() with true in Watcher::wait_resumed`
- `crates/daemon/src/watch/answer_wake/compose/pending.rs:351: replace match guard more_time() with false in Watcher::wait_resumed`
- `crates/daemon/src/watch/answer_wake/compose/pending.rs:483: replace < with <= in Watcher::enter_when_it_can`
- `crates/daemon/src/watch/answer_wake/compose/pending.rs:483: replace < with == in Watcher::enter_when_it_can`

## Coverage

`cargo llvm-cov` over the same packages and arguments. Changed lines: of the lines the diff changes in a named file, those llvm-cov measures, covered on base (the lines it removes) and on head (the lines it adds); head's share must not be lower. Lost: a covered line of base that is unchanged on head and not covered there.

| File | Changed lines covered, base | Changed lines covered, head | Base covered | Head covered | Unchanged lines lost |
|---|---|---|---|---|---|
| `crates/daemon/src/clock.rs` | - | - | 0 | 30 | 0 |
| `crates/daemon/src/fanout.rs` | - | - | 253 | 241 | 12 (lines 684, 685, 693, 694, 698, 699, 700, 701, 703, 704, 705, 706 on head) |
| `crates/daemon/src/foreground.rs` | - | - | 198 | 193 | 6 (lines 339, 340, 342, 343, 354, 585 on head) |
| `crates/daemon/src/paste_mode.rs` | - | - | 155 | 156 | 0 |
| `crates/daemon/src/process_reads.rs` | - | - | 104 | 101 | 3 (lines 255, 256, 257 on head) |
| `crates/daemon/src/watch.rs` | - | - | 1014 | 1015 | 0 |
| `crates/daemon/src/watch/answer_wake/compose.rs` | 1/1 | 1/1 | 373 | 373 | 0 |
| `crates/daemon/src/watch/answer_wake/compose/codex.rs` | 0/0 | 0/0 | 222 | 222 | 0 |
| `crates/daemon/src/watch/answer_wake/compose/held.rs` | 2/2 | 14/14 | 172 | 185 | 0 |
| `crates/daemon/src/watch/answer_wake/compose/pending.rs` | 17/19 | 26/28 | 337 | 344 | 2 (lines 520, 521 on head) |
| `crates/daemon/src/watch/answer_wake/compose_clock.rs` | - | - | absent | 42 | 0 |
| `crates/daemon/src/watch/timing.rs` | - | - | 11 | 17 | 0 |

333 other files have the same covered-line count and lose no line.

Lost in `crates/daemon/src/fanout.rs`:

- head line 684 (base 684): `last_size = Some(now);`
- head line 685 (base 685): `pending = Some(now);`
- head line 693 (base 693): `let at = if boundary.at_ground() {`
- head line 694 (base 694): `Some(0)`
- head line 698 (base 698): `if let Some(at) = at {`
- head line 699 (base 699): `let tail = output.split_off(at);`
- head line 700 (base 700): `boundary.feed(&tail);`
- head line 701 (base 701): `if !output.is_empty() {`
- head line 703 (base 703): `}`
- head line 704 (base 704): `let _ = tx.send(bytes::Bytes::from(size_marker(columns, rows)));`
- head line 705 (base 705): `pending = None;`
- head line 706 (base 706): `output = tail;`

Lost in `crates/daemon/src/foreground.rs`:

- head line 339 (base 339): `}`
- head line 340 (base 340): `if flags.ends_with(valued) {`
- head line 342 (base 342): `}`
- head line 343 (base 343): `continue;`
- head line 354 (base 354): `None`
- head line 585 (base 585): `None => return program.to_string(),`

Lost in `crates/daemon/src/process_reads.rs`:

- head line 255 (base 255): `let remaining = until.saturating_duration_since(Instant::now());`
- head line 256 (base 256): `if remaining.is_zero() { return None; }`
- head line 257 (base 257): `available = self.free_sync.wait_timeout(available, remaining).unwrap().0;`

Lost in `crates/daemon/src/watch/answer_wake/compose/pending.rs`:

- head line 520 (base 502): `idle_since = None;`
- head line 521 (base 503): `continue;`

## Fix replay

Each fix taken out of head (its non-test files reverted, or a removal patch written on head applied), then `cargo test` run. It must go red.

| Fix | Taken out by | Files | Result |
|---|---|---|---|
| `ov-1540-slow-read-held.patch` | removal patch | 1 | red |
| `ov-645-torn-registry-held.patch` | removal patch | 1 | red |
| `ov-827-teller-leaves-the-box.patch` | removal patch | 1 | red (the diff touches in-file tests too) |
| `ov-827-parks-past-the-window.patch` | removal patch | 1 | red |
| `ov-816-stopped-turn-gives-up.patch` | removal patch | 1 | red |

## Verdict

**Does not hold, or not shown**: see the rows above marked no, lower, lost or not red, and any missing part.
