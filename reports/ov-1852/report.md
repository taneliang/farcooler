# ov-1852: template repository and table folds (the scripted agent is not done)

Item 5 of the option-B plan (`docs/research/test-architecture.md` section 7).
**This lands part of the ticket.** The template repository and the three table
folds are done. The scripted agent on `FakeRunner` is not, and the reason is
below.

## What changed

- **Template repository** (`workflow_runtime/template_repo.rs`).
  `coding_tests::configured` used to run `git init`, five `git config`s and a
  commit for every runtime. Now it copies a template repository. There is one
  template per seed (empty, fast-checks, layers-conflict), made once per test
  process in `farcooler_core::scratch`.
  - Under nextest each test is its own process, so this only saves work across
    the rows of a table test. Seeding cost 14 ms here, so the saving is small.
    What it buys is a fixed starting repository that later moves can share.
- **`table`.** It runs every row at once, each on its own thread with its own
  current-thread tokio runtime, and reports every failing row, not just the
  first.
  - It uses threads rather than tasks because the native fixture's hooks
    (`TEST_ARGV`, `VERDICT_QUIET_FOR`) are thread-local.
  - ov-993 had split these tables into separate tests because running the rows
    one after another took 10-12 s. Running the rows at the same time keeps
    that from coming back.
- **coding_tests.rs**:
  - `a_crash_after_stage`'s 7 tests are now one table:
    `workflow_coding_crash_each_stage_reconciles_facts_without_reexecution`.
  - `not_success_is_uncertain` and `a_failure_fails` (6 tests) are now one
    table: `workflow_coding_exit_prose_dirty_checks_and_ci_provenance_are_not_success`.
- **gate_tests.rs**, `parallel_fixture`:
  - Five tests that each looped over their cases one after another are now one
    9-row table: `the_review_route_reads_the_real_diff_and_the_review_and_its_gate_both_decide`.
    The five were light review and gate overlap, full route and rejection,
    report paths and binary numstat, security paths, and omitted keychain path
    with the documented rules.
  - The 8-attack admission test is a table, with its rows run at once.
  - Six `parallel_fixture` tests stay as they were: cancel, restart reap,
    resume after interruption, shutdown, receipt recovery and the ordered
    sequence. Each drives its own procedure, so a table row would hold the
    whole test.

Every assertion in the folded tests is kept. Two small changes:
- The route rows all call `validate_definition` before they enqueue. Before,
  only three of the tests did.
- The light-review recovery check runs in the two rows that use the fixture's
  own rules, as it did in the test it came from.

## nextest time, `workflow_runtime::(coding_tests|gate_tests)::`

Carson, `cargo nextest run -p farcooler-daemon --lib`, default profile (6
threads).

| | Tests | Wall | Sum of test times |
| --- | --- | --- | --- |
| Before (`e21f6bc66`) | 77 | 95.4 s | 551.8 s |
| After, run 1 | 62 | 51.2 s | 265.5 s |
| After, run 2 | 62 | 63.2 s | 358.6 s |

| Group | Before | After (run 1 / run 2) |
| --- | --- | --- |
| The 18 tests folded into 3 tables | 146.0 s | 14.7 s / 20.7 s |
| `security_policy_refuses_…` (8 rows) | 8.4 s | 0.9 s / 1.0 s |
| The 59 tests left alone | 405.8 s | 250.8 s / 337.9 s |

The tests left alone vary from run to run with machine load, so the template
can't be credited with their difference. The folds are where the time went:
the route rows took about 13 s each when they ran one after another, and all
nine now take 7-9 s together.

The whole `workflow_runtime::` module also ran once with the shared fixture
change: 720 of 727 passed. Six of the seven failures were tests that need the
`farcooler` CLI binary, which wasn't built yet. The seventh was `build_cap`
(disk sizes). All seven passed on a rerun after `cargo build -p farcooler-cli`.

## Why the scripted agent on FakeRunner is not here

`FakeRunner` has no production caller (docs/pane-runner.md: "No module uses
it yet"), and the two files run their agents on paths that don't go through
it:

- **coding_tests.rs** uses the command harness. `adapter.py` is an owned
  subprocess (`effect_runner::owned`), with its process group, pid file, log
  socket and reaping. No pane is involved.
- **gate_tests.rs** uses `native_in`. `run_native` opens a real tmux pane
  under farcoolerd's hold, then:
  - attaches the fanout for the log,
  - runs `engine_stuck::watch`, `native_control::controlled`,
    `watch_view::publish_effect` and `follow_bracketing`, all on `TmuxServer`,
  - reads hooks over a Unix socket.

For a scripted agent on `FakeRunner` to drive either file, one of those paths
first has to call `PaneRunner`. That is a change to production code, and for
the native path it is plan item 7 ("retire the `native_in` real-tmux path").
I didn't fold that into a test ticket. Doing so would mean changing the native
launch, the stuck watch and freeze control without the tests that guard them
already moved.

There is a second problem. A `FakeRunner` program is a synchronous closure run
under the runner's lock. The agents here talk to the daemon over the hook
socket, on the same tokio runtime, and they run git in the worktree. The
scripted agent will need a way to send hooks without blocking: an `Os` call
that queues a hook, or a hook channel that skips the socket.

Proposed split:
1. Item 7a: `run_native` takes a `PaneRunner`, with `TmuxRunner` in
   production. Add a hook channel `FakeRunner` programs can use.
2. Then this ticket's remaining half: one scripted agent (a `Program`) in
   place of `interactive.py` and gate_tests' `AGENT`. Move gate_tests onto it
   and the template.
3. `adapter.py` (command harness) needs a command-runner seam of its own, or
   coding_tests' command-harness tests stay on real processes, which are
   already fast (about 1 s each).
4. `stand_in.pl` belongs to `watch::answer_wake`, which neither file uses. It
   moves with item 7's `native_control` work.

## Section 6 proof

Run on GitHub with `scripts/test-proof.py` (docs/test-proof.md); nothing ran
mutants or coverage on carson.

- **Files:** `workflow_runtime/coding_review_policy.rs` and `review_agent.rs`.
  These are the code the folded route and admission tables test. The crash and
  not-success tables test the engine as a whole, so no single file stands for
  them. Coverage covers the whole `farcooler-daemon` package.
- **Test arguments:** `-- workflow_runtime::coding_tests:: workflow_runtime::gate_tests::`.
  No test outside these two files changed. `template_repo.rs` is new and is
  used only by them.
- **Fix replay.** None of section 6's 46 test-carrying fixes added a test this
  ticket folds. The folded tests came from features: ov-993's split, and
  ov-1194's review routing and security policy. The three replay-set fixes
  that touch `gate_tests.rs` (a94f63219, 5d2ecfec1, d7f75458c) no longer
  revert on this head, and the tests they added weren't folded. So the replay
  uses removal patches instead, one for each rule the tables guard. Each was
  checked here first: it turns red exactly the rows for its rule, and the
  clean head is green.

| Patch | Rule removed | Rows that go red locally |
| --- | --- | --- |
| `route-security-paths.patch` | Security paths force full review | omitted keychain path, documented definition |
| `route-binary-full.patch` | Binary numstat forces full review | binary numstat |
| `ci-foreign-head.patch` | A CI run for another head is not success | ci-wrong |
| `crash-restart-ignores-settled-facts.patch` | Restart reconciles a settled stage's facts, rather than trusting only the journal | all 7 crash rows |

I also wrote and dropped two removals that stayed green: the admission
"bypasses required security reviews" check and the dirty check in
`verify_candidate`. Other checks still catch those regressions (an admission
path ahead of the first, and `verify_tree` for the second), so neither patch
removed a rule.

Local note: the gate rows need `farcoolerd` built (`cargo build -p
farcooler-daemon --bins`). Without it, every route row fails with `Failed`.

PROOF_TABLE
