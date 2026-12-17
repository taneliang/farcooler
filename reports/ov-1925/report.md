# ov-1925: builders' own cargo in the machine's CPU budget

Each Build and Review now finds the runner's `cargo` first on its PATH. In this repo that cargo runs
`scripts/cargo_budget.py`, which holds slots of the ov-1887 budget and gives cargo the budget's jobserver. The
design is in docs/landing-check.md, "One CPU budget for the whole machine". Measured on carson (12 threads, load
limit 20, so 15 slots), Dec 17 2026.

## Before: one live hour, 14:50 to 15:50

`sample.py` read /proc every 10 to 15 s (276 samples). For each rustc and test process it noted the builder it
belongs to (its worktree's ticket), how many there were, and their threads. `hour.py` sums them up. The runner
was the one before this change.

| | Result |
|---|---|
| 1-minute load | max 28.7, mean 18.6; 121 of 276 samples at 20 or more |
| rustc of builders at once | max 14, mean 2.1 (all rustc: max 16) |
| At load 20 or more | 5.9 rustc, 2.3 test processes with 15.2 threads on average |
| Builders seen | 10 (ov-1899, 1904, 1906, 1907, 1908, 1914, 1925, 1927, and their gates) |

| Builder | rustc max | test processes max | test threads max |
|---|---|---|---|
| ov-1914 | 12 | 0 | 0 |
| ov-1908 | 10 | 4 | 60 |
| ov-1907 | 8 | 0 | 0 |
| ov-1904 | 7 | 4 | 32 |
| ov-1906 | 7 | 4 | 49 |
| ov-1899 | 5 | 0 | 0 |
| ov-1927 | 4 | 0 | 0 |
| ov-1925 (this ticket's own tests) | 3 | 4 | 47 |
| "other" (no worktree: the canary daemon's tree, tests that clear the environment) | 14 | 0 | 0 |

- A builder's cargo ran up to 12 rustc. Steps get no `CARGO_BUILD_JOBS` unless the workflow sets one, so cargo
  uses every core. The ticket's "4 by default" holds only for test threads (`NEXTEST_TEST_THREADS=4`).
- **In this hour compiles were not what held load over 20.** At those times about 6 rustc ran in all. The rest was
  test threads, agents, the canary daemon (43% of a core in one look) and system time (24% in one `top`). This
  change bounds compiles. It doesn't bound those.

Raw samples are not committed, being 276 lines of JSON in the build folder. The table above is all of what they
say.

## Replays: five builders at once, plain and in the budget

`replay.sh`: N builders, each running a cold `cargo build -p farcooler-store` (82 crates) in its own target, started
3 s apart. "Plain" is cargo as a builder runs it today. "Budget" puts the shim first on PATH. Samples every 2 s are
in the `*.txt` files here: load, all rustc, the replay's rustc, and slots held.

| Run | Load at start | Load max | Samples at 20+ | Replay's rustc max | Wall per builder (mean) |
|---|---|---|---|---|---|
| five-plain-1 | 14.1 | **64.8** | 57 of 61 | 54 | 179 s |
| five-budget-1 | 18.6 | **18.6** | 0 of 114 | 7 | 236 s (+32%) |
| five-plain-2 | 8.5 | **57.8** | 57 of 63 | 56 | 169 s |
| five-budget-2 | 7.9 | **25.6** | 49 of 94 | 15 | 186 s (+10%) |
| lone-plain-1 | 12.8 | 20.0 | 2 of 32 | 12 | 71 s |
| lone-budget-1 | 16.5 | 17.1 | 0 of 53 | 15 | 115 s |

**The orchestrator stopped these replays**: a plain run took carson's load to 48 and more, and the charter forbids
load runs there. No "after" hour of live builders was possible either. That needs the runner rebuilt with this
change, and the builders in this hour ran the old one. So the third acceptance item is **not shown**. What the
replays do show:

- **Compiles stay within the budget.** In the budget, the five builders never ran more than 15 rustc between them.
  Plain, they ran 56.
- **Load can still pass 20 when work outside the budget is heavy.** In five-budget-2, builder 1 started alone at
  load 8 and took all 15 slots. The other replay builders then held theirs, and the live board added about 10 of
  load. A lent token comes back only when its rustc ends, so slots fell from 15 to 8 over 90 s while load stood at
  21 to 25. This is ov-1887's lending as it is (lend below 70% of the limit). The budget leaves 5 of load for
  everything else, and this board used more than that.
- **Wall time depends on load outside the budget.** Above load 14 nothing is lent, so each builder runs only the
  one job it holds. In five-budget-1 and lone-budget-1 the board already held load at 15 to 18, and the builders
  ran one rustc each for most of the run: +32%, and 115 s against 71 s. When the board is quieter (five-budget-2),
  it's +10%. Once every builder's cargo is in the budget, less of the load is outside it, but no run here could
  show that.
- **A lone builder on a quiet machine gets the whole budget.** lone-budget-1 reached 15 rustc as soon as load fell
  under 14. The unit test shows the same.

## Tests

- `scripts/cargo-budget-test.py` (6 tests, new; runs in `lane-gate.py --self-test`): three builders, each a real
  `cargo_budget.py` in front of a fake cargo that takes every jobserver token it can, never run more than the
  budget's 4 jobs between them. A builder alone gets all 4. Commands that compile nothing, a cargo inside a held
  step, and CI run as before. The exit status passes through.
- `machine_limits::tests::an_agents_step_runs_its_cargo_through_the_budget` (Rust): a Build or Review gets the shim
  first on PATH, and a check or landing check doesn't. Outside a git tree, and in a tree without the script, the
  shim runs the next cargo. In a tree with the script it runs that script.
- All of `workflow_runtime::` (752 tests) passes. The first run's 8 failures were 6 tests that need the
  `farcooler` CLI built first and 2 that timed out under load; each passed when run again.
  landing-policy-test, rust-select-test and machine-budget-test pass, and clippy is clean.
- The test proof (run 50181235455): **2 of 2 mutants in the changed lines caught.** Coverage has no result on
  either side: `a_build_step_runs_nextest_with_its_build_jobs` (ov-1857) needs `cargo nextest`, which the proof's
  runner lacks, and it fails on base the same way.

## Follow-ups

- The live "after" hour, once the runner ships this change. Run `sample.py` and `hour.py` from this folder.
- If load still passes 20 with every builder's cargo in the budget, tune ov-1887's lending: stop lending sooner
  after a quiet start, or count work outside the budget, rather than add more slots.
- Test threads and work outside cargo were most of this hour's load. ov-1857's cap of 4 test threads per step
  still allows 5 × 4 test processes, many of them multi-threaded.
