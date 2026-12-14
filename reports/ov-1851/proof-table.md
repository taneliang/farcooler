# Test proof: ov-1851

Base `dff87d736`, head `e350fa9c0`. `cargo test` arguments: `-- answer_wake::tests::compose watch::timing clock::test`. 5 mutant shards. Run: https://github.com/taneliang/farcooler/actions/runs/49359812061

## Mutants in the changed lines

Head only, every mutant of the lines `git diff base head` touches in each file, and each must be caught; a timeout counts as caught. cargo-mutants: `--in-diff --in-place --sharding=round-robin --shard k/n`, nextest `--fail-fast`.

| File | Caught | Timed out | Missed | Unviable | Holds |
|---|---|---|---|---|---|
| `crates/daemon/src/clock.rs` | 6 | 0 | 0 | 0 | yes |
| `crates/daemon/src/watch.rs` | 0 | 0 | 0 | 1 | yes |
| `crates/daemon/src/watch/timing.rs` | 0 | 0 | 0 | 1 | yes |
| `crates/daemon/src/watch/answer_wake/compose.rs` | 0 | 0 | 0 | 1 | yes |
| `crates/daemon/src/watch/answer_wake/compose/held.rs` | 2 | 0 | 0 | 0 | yes |
| `crates/daemon/src/watch/answer_wake/compose/pending.rs` | 30 | 0 | 0 | 3 | yes |
| `crates/daemon/src/watch/answer_wake/compose/codex.rs` | 0 | 0 | 0 | 0 | yes |

## Coverage

`cargo llvm-cov` over the same packages and arguments. Changed lines: of the lines the diff changes in a named file, those llvm-cov measures, covered on base (the lines it removes) and on head (the lines it adds); head's share must not be lower. Lost: a covered line of base that is unchanged on head and not covered there.

| File | Changed lines covered, base | Changed lines covered, head | Base covered | Head covered | Unchanged lines lost |
|---|---|---|---|---|---|
| `crates/daemon/src/clock.rs` | 0/1 | 15/15 | 0 | 36 | 0 |
| `crates/daemon/src/foreground.rs` | - | - | 192 | 198 | 0 |
| `crates/daemon/src/paste_mode.rs` | - | - | 156 | 155 | 1 (lines 312 on head) |
| `crates/daemon/src/proc_table.rs` | - | - | 60 | 61 | 0 |
| `crates/daemon/src/watch.rs` | 0/0 | 1/1 | 1014 | 1015 | 0 |
| `crates/daemon/src/watch/answer_wake/compose.rs` | 1/1 | 1/1 | 373 | 373 | 0 |
| `crates/daemon/src/watch/answer_wake/compose/codex.rs` | 0/0 | 0/0 | 222 | 222 | 0 |
| `crates/daemon/src/watch/answer_wake/compose/held.rs` | 2/2 | 14/14 | 172 | 186 | 0 |
| `crates/daemon/src/watch/answer_wake/compose/pending.rs` | 19/21 | 41/41 | 336 | 361 | 0 |
| `crates/daemon/src/watch/answer_wake/compose_clock.rs` | - | - | absent | 42 | 0 |
| `crates/daemon/src/watch/screen_cache.rs` | - | - | 32 | 26 | 6 (lines 64, 65, 66, 67, 75, 114 on head) |
| `crates/daemon/src/watch/timing.rs` | 0/0 | 6/6 | 85 | 91 | 0 |

333 other files have the same covered-line count and lose no line.

Lost in `crates/daemon/src/paste_mode.rs`:

- head line 312 (base 312): `task.abort();`

Lost in `crates/daemon/src/watch/screen_cache.rs`:

- head line 64 (base 64): `fn stagger_of(pane: &TaggedPane) -> Duration {`
- head line 65 (base 65): `let n: u64 = pane.pane_id.trim_start_matches('%').parse().unwrap_or(0);`
- head line 66 (base 66): `Duration::from_secs(n % STAGGER)`
- head line 67 (base 67): `}`
- head line 75 (base 75): `&& self.at.elapsed() < age_limit + stagger_of(pane)`
- head line 114 (base 114): `return Ok(taken.screen.clone());`

## Fix replay

Each fix taken out of head (its non-test files reverted, or a removal patch written on head applied), then `cargo test` run. It must go red.

| Fix | Taken out by | Files | Result |
|---|---|---|---|
| `ov-1540-slow-read-held.patch` | removal patch | 1 | red |
| `ov-645-torn-registry-held.patch` | removal patch | 1 | red |
| `ov-816-stopped-turn-gives-up.patch` | removal patch | 1 | red |
| `ov-827-parks-past-the-window.patch` | removal patch | 1 | red |
| `ov-827-teller-leaves-the-box.patch` | removal patch | 1 | red (the diff touches in-file tests too) |

## Verdict

**Does not hold, or not shown**: see the rows above marked no, lower, lost or not red, and any missing part.
