# ov-1887: one CPU budget for every landing check

Every step of a landing check now holds slots from one machine-wide set, `scripts/machine_budget.py`. So does a
cargo command under `scripts/heavy`. How it works: docs/landing-check.md, "One CPU budget for the whole machine".
Measured on carson (12 cores, load limit 20, so 15 slots), Dec 16 2026.

## Replay: two landing checks at once plus a cargo build

| | Result |
|---|---|
| 1-minute load, highest of 83 samples 5 s apart | **18.52** |
| Mean | 14.8 |
| Samples at 20 or more | 0 |
| Length | about 7 minutes, one run |
| Check A, check B | passed in 394 s and 417 s |
| `cargo build --workspace`, from an empty target | passed in 305 s |

Samples: `replay-load.csv`. Scripts: `replay.sh`, `run.sh`.

- `HEAVY_LOCK_HELD=1` let both checks past the machine lock. Without it the second would have queued and they would
  not have overlapped.
- The build was a bare `cargo build` with 4 jobs, outside the budget. Under `scripts/heavy` it would be inside.
- Other agents' work was on the machine too: load was 5.5 at the start.

## One check alone

The same small change each time (a line in `farcooler-client` and one in the web client), third-party crates built.

| Run | Before | After |
|---|---|---|
| 1 | 214 s | 220 s |
| 2 | 198 s | 201 s |
| 3 | 242 s | 199 s |
| Median | 214 s | 201 s |
| Highest 1-minute load | 18.1 | 11.4 |

**Don't read this as a speedup.** The machine was busier during the "before" runs (load 10 to 13 at their start,
against 4 to 9). The fairest pair is the fastest of each: 198 s and 199 s.

- A first "before" run 3 is left out. The engine stopped it for 244 s for a landing check, and two browser checks
  then failed. It was run again.
- The first version (12 slots, lints sharing the builds' tokens) took 268 s. Lints now have a fixed share, and there
  are 15 slots.
- The two load thresholds (lend below 14, start below 16) were tightened after the "after" runs and before the
  replay. Load never reached 14 in those runs, so they would not have acted.
- The "before" cold start, which warmed the target, reached load 32.8 on its own. A cold check was not timed with
  the budget.

## Choices

- **File locks, not one shared FIFO.** A killed compiler never returns its token, so a machine-wide FIFO would drain
  over days. The kernel frees a lock however its holder ends. Each gate lends its slots through a FIFO of its own.
- **Slots of a gate the engine stopped don't count**, or the engine's check would wait for a builder it paused.
- **A nextest run keeps its slots while it compiles.** That leaves some idle, and one check alone was still no slower.

The ticket says nextest ran 6 threads. The gate set 16 (ov-1656); that is now the most it gets.

## Tests

`machine-budget-test.py` (11 tests, new) runs inside `lane-gate.py --self-test`, so CI runs it with no workflow
change. That self-test passes, as do those of heavy_lock, gate-evidence, its mutation test, engine-gate and
rust-select.

## Limits

- Work that nobody wrapped, such as an agent's own `cargo build`, takes no slots. The gates only make room for it by
  lending less as load rises, so several such builds at once can still pass the limit.
- A check from a branch without this change doesn't use the budget.
