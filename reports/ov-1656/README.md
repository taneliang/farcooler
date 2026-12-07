# ov-1656: the local Rust plan under 15 minutes

## Where the time went (before)

Sources: `rust-timings.jsonl` and `rust-lints-timings.jsonl` of the last four full
landing gates on this Mac (Dec 5), under
`~/Library/Application Support/com.farcooler.FarCoolerCanary/workflow/output-wf1-<id>/`.
Seconds, rounded. Columns are `0b4527b6`, `9b6b8323`, `8bc11fe5` and `0a89685d`.
Skipped installer steps (0 s) are left out.

| job | step | 0b4527b6 | 9b6b8323 | 8bc11fe5 | 0a89685d |
|---|---|---:|---:|---:|---:|
| rust (quick) | `tmux-leak-check.py --self-test` | 11 | 11 | 12 | 12 |
| rust (quick) | `test-leak-check.py --self-test` | 21 | 21 | 21 | 21 |
| rust | `rustup target add`, `cargo fetch`, `go mod download` | 2 | 4 | 2 | 2 |
| rust | `cargo check -p farcooler-tailcat --features linked` | 123 | 122 | 117 | 133 |
| rust | same, `--target aarch64-unknown-linux-musl` | 123 | 120 | 123 | 138 |
| rust | `cargo nextest run -p farcooler-tailcat --features helper` | 14 | 78 | 81 | 100 |
| rust | five `cargo nextest run -p farcooler-daemon --features tailcat-helper --test …` | 192 | 126 | 118 | 184 |
| rust | `cargo check -p farcooler-daemon --features tailcat --all-targets` | 33 | 32 | 41 | 34 |
| rust | `cargo build --workspace --bins` (+ channel aliases) | 55 | 54 | 55 | 90 |
| rust | `python3 scripts/quarantine-test.py` | 16 | 16 | 16 | 19 |
| rust | `./scripts/rust-archive.sh` (test-profile build + 2 s packing) | 150 | 156 | 144 | 112 |
| rust | **full nextest run from the archive** (7,090–7,916 tests) | **649** | **642** | **646** | **689** |
| rust | `cargo test --workspace --doc` | 4 | 4 | 4 | 5 |
| rust-lints (beside) | six `cargo clippy` variants | 451 | 441 | 432 | 507 |
| | **Rust plan span** (first Rust step start to last end) | **1477** | **1468** | **1462** | **1628** |

The Rust job ran every step in series. Before the archive it spent 420–480 s on
CI's tailcat feature checks and tests, and those steps queued behind Clippy for
the shared target's Cargo lock: the "check" times above are mostly
`Blocking waiting for file lock on build directory`. Every other family had
finished 450–630 s before Rust did, so Rust alone set the landing's length.

The span also includes about 50 s of other jobs' quick checks. The Rust quick
self-tests run first in the serial quick phase, and the families start after it.

### Slowest builds

1. The full test-profile build inside `rust-archive.sh`: 112–156 s, of which
   `farcooler-daemon`'s test targets are about 100 s (`Finished test profile … in 1m 43s`).
2. The tailcat feature checks and tests: 420–480 s together, mostly lock waits plus one
   `farcooler-daemon` rebuild per feature set.
3. `cargo build --workspace --bins`: 54–90 s.
4. The six Clippy variants: 430–510 s on the lint family, beside the Rust job.

### Slowest tests

The full run is limited by its six test threads. The test durations add up to
3,610–3,870 s, and divided by six that is 601–644 s, within a few percent of the
run's wall time. The 5,203 tests under 0.1 s add up to only 109 s. The time is in
the 806 tests that take 1 s or more (2,840 s in total), nearly all in
`farcooler-daemon`'s `workflow_runtime` modules, which drive real git, python
and timers. By binary, `farcooler-daemon` (lib) takes 2,860–3,040 s of the total
and `a_cutover_survives_every_crash` 217–238 s; nothing else exceeds 85 s.

| test | mean s | range |
|---|---:|---|
| `daemon gate_tests::a_claude_reviewer_without_a_verdict_settles_when_idle_or_exited_or_at_the_step_deadline` | 32.6 | 32.3–33.0 |
| `daemon coding_verbs_tests::enospc_during_cherry_pick_retries_the_fold_without_split_or_rework` | 31.2 | 30.3–32.9 |
| `daemon coding_verbs_tests::prelaunch_gate_enospc_retries_boundedly_without_split_or_rework` | 26.5 | 25.5–27.8 |
| `daemon coding_verbs_tests::a_ci_wait_waits_on_every_workflow_it_names_that_the_push_started` | 20.0 | 19.2–20.9 |
| `daemon gate_tests::a_review_runs_with_the_model_its_changed_paths_earn_and_the_workflows_words` | 18.7 | 18.1–19.3 |
| `daemon process_logs::tests::workflow_get_with_a_long_history_carries_live_tails_only` | 18.3 | 16.0–22.1 |
| `daemon coding_native::unread_tests::a_landing_gate_keeps_a_native_builds_pane_until_it_resumes_and_finishes` | 18.0 | 17.5–18.6 |
| `daemon coding_native::unread_tests::a_native_builder_pauses_and_finishes_during_a_gate_without_probe_injection` | 17.7 | 17.4–17.8 |
| `daemon fold_trees_tests::a_cancelled_group_keeps_its_output_until_the_running_effect_settles` | 17.6 | 17.5–17.7 |
| `daemon coding_remote_tests::a_download_that_outlasts_its_limit_fails_the_ticket_with_a_sentence` | 17.3 | 17.2–17.4 |
| `daemon coding_red_base_tests::a_real_red_holds_a_gated_group_and_the_marked_fix_passes_it` | 16.0 | 15.2–16.8 |
| `cli a_remote_runner_is_reached_over_plain_ssh::runner_install_puts_a_working_runner_on_a_bare_host_over_plain_ssh` | 15.9 | 14.9–17.4 |

No single test sets the length: the slowest is 33 s inside a 640 s run.
Splitting one test would save at most 33 test-seconds, about 5 s of wall time
at six threads.

## After: three landing gates under 15 minutes

Each is a full local landing gate on this Mac, all six families (wire,
doc-comments, relay, site, rust, web) at once, run with the same command the
engine runs:

    python3 scripts/lane-gate.py --landing --full-rust --fail-fast --keep-target --log-dir <dir>

on this branch at `79bb1e590` (16 test threads), against the engine's base.
Each gate's `*-timings.jsonl`, `rust-span.py` output and full-run summary are in
`gates/gateN/`. Spans are from `reports/ov-1656/rust-span.py`.

| | gate 2 | gate 3 | gate 4 |
|---|---:|---:|---:|
| whole gate | all steps passed | all steps passed | all steps passed |
| quick phase (Rust self-tests, then others) | 27 | 96 | 27 |
| `cargo build --workspace --bins` | 38 | 1 | 0 |
| `rust-archive.sh` (test-profile build + pack) | 93 | 5 | 5 |
| **full nextest run from the archive** | **578** | **525** | **539** |
| `cargo test --workspace --doc` | 5 | 4 | 5 |
| rust-lints, beside: Clippy / `quarantine-test.py` | 47 / 22 | 1 / 33 | 1 / 33 |
| **Rust plan span** | **741 (12.4 min)** | **630 (10.5 min)** | **576 (9.6 min)** |
| from the first cargo step | 714 | 535 | 549 |
| full run: tests run / passed / skipped | 7,875 / 7,875 / 61 | 7,875 / 7,874 + 1 rerun / 61 | 7,875 / 7,875 / 61 |
| all families' wall time | 956 | 666 | 678 |
| longest other family | web 957 | wire 778 | wire 723 |

Gate 2 rebuilt what the new commit's build stamp touched (131 s of build and
archive); gates 3 and 4 found the tree as gate 2 left it. Other lanes were
building and testing on the Mac throughout; the 15-minute load average was
15-16 at the end of each gate.

**No test dropped.** Every gate ran 7,875 tests and skipped 61, the same as
main's own landing gate on this base (`output-wf1-5c1f436e…`: 7,875 run, 61
skipped). The before range of 7,090-7,916 was main moving, not the policy. In
gate 3, `farcooler-daemon service::launch_prompt_tests::tmux_refuses_a_long_prompt_inline_and_takes_it_through_the_file`
failed after 1.2 s (`tmux takes the file form: TmuxUnavailable`, right after the
refused inline window) and passed when `gate-flaky.py` reran it alone. It is
not in any earlier gate's `flaky-log.tsv`.

**The Rust family no longer sets the landing's length.** In every gate, wire
or web ran longer than Rust.

### Gate 1: twelve threads under heavy load

Gate 1 ran at `9da4c21c3`'s policy, twelve test threads, while another lane
built and tested beside it (load average 40-47). Its Rust plan took 873 s
(14.5 min), 7,875 of 7,875 passed, with the full run at 831 s. The test
durations summed to 9,169 s, against 4,136 s in main's six-thread gate on the
same base, so twelve threads left almost no margin, and the plan moved to
sixteen. Its web family failed on
this session's environment, not the change (below), so it does not count as
one of the three.

### What changed, and why it is enough

- Clippy, the feature-variant checks and `quarantine-test.py` run beside the
  archive, niced, in `target/rust-lints` (465 MB here), so they no longer hold
  the main target's Cargo lock ahead of the archive build. Before, they cost
  the Rust job 420-480 s ahead of its archive.
- protocol's build stamp is pinned for the gate, so a git index write no
  longer rebuilds the workspace before the archive (270-640 s before).
- The archive run uses 16 test threads, not 6. Its wall time is close to the
  summed test durations over the threads: replaying gate 1's 7,875 durations
  on twelve threads gives 777 s in nextest's order, 777 s with the daemon's
  lib first and 764 s longest-first, against 810 s measured; gate 4's on
  sixteen give 504 s against 521 s. Order cannot help, only the pool can. `scripts/landing_policy.py` keeps it at twice the cores at most.

What is left on the path is the run itself: about 520-580 s on a warm tree,
plus up to 130 s of build when the change touches many crates.

### The earlier gates the review measured

`output-wf1-5c1f436e…` and the 1,300-1,550 s gates before it ran main's
policy, not this branch's: six test threads and only Clippy beside the build.
Their 722 s full run at six threads is the 690 s that their summed durations
over six predict.

### Running the gate from a lane session

Two things in this session's environment, not in the engine's, broke the web
family; both were worked around for gates 2-4 without touching the repo:

- `node` on the session's PATH was nvm's x86 v20 build ("Bad CPU type"), so
  the gates ran with nvm's v24 (`.nvmrc`) first on PATH.
- `local-workday.mjs` puts its daemon socket under `$FARCOOLER_SCRATCH`. Spelled
  `/private/tmp/farcooler-scratch-<16 hex>`, the socket path is 110 characters,
  past the 103 a Unix socket allows ("path must be shorter than SUN_LEN"). The
  gates used the same directory spelled `/tmp/…`, 102 characters.

