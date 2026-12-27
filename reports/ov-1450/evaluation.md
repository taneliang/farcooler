# ov-1450 background tmux inventory cost

## Method

`measure.py` starts `farcoolerd` on a private `FARCOOLER_HOME` and tmux socket in the scratch, opens shell panes, and records every tmux call's wall time for 60 seconds (`RUST_LOG=farcooler_tmux::calls=debug`). A busy pane prints a line every half second. The load is the host's own: a 12-core Linux machine running the board, tmux 3.6, one-minute load average 8 to 16. No load was generated. Duty cycle is the share of the window during which at least one call was in progress.

Nothing here was measured on a Mac.

## Before

Four idle panes (load 8.7 to 11.5):

| command | calls/min | p50 ms | p90 ms | p99 ms | max ms |
| --- | --: | --: | --: | --: | --: |
| list-panes | 61 | 3.4 | 25.0 | 59.9 | 59.9 |
| capture-pane | 12 | 3.3 | 17.3 | 66.6 | 66.6 |
| all | 73 | 3.3 | 25.0 | 66.6 | 66.6 |

Duty cycle 1.07%. A second run (load 11.5) gave the same counts, p90 4.3 ms, max 7.3 ms, duty cycle 0.45%.

Eight busy and four idle panes (load 7.7 to 10.3):

| command | calls/min | p50 ms | p90 ms | p99 ms | max ms |
| --- | --: | --: | --: | --: | --: |
| capture-pane | 490 | 3.2 | 4.4 | 7.2 | 19.7 |
| list-panes | 62 | 3.9 | 5.0 | 11.4 | 11.4 |
| all | 552 | 3.3 | 4.6 | 7.3 | 19.7 |

Duty cycle 3.30%.

With 60 samples, p99 is the maximum.

## The idle cadence

- 60 `list-panes` a minute: the watcher samples every second (`SAMPLE_INTERVAL`), and every live state, title, exit and screen stamp comes from that read.
- 1 `list-panes` a minute: the backstop reconcile (`BACKSTOP_INTERVAL`).
- About 3 `capture-pane` a minute for each idle pane: the screen cache re-reads a screen that has not moved after 20 to 29 seconds (`MAX_AGE` and its stagger).

The census's 64 is the 61 reads of the panes and its one pane's screen.

## Change

`farcoolerd` now asks for `list-panes` over one control-mode client (`crates/tmux/src/read_channel.rs`). The cadence is unchanged, so updates arrive as soon as before. Anything unexpected from the client falls back to the old spawn.

The screen re-reads are unchanged: they are the backstop for output that tmux's activity numbers miss.

## After

Four idle panes (load 11.9 to 16.2):

| command | calls/min | p50 ms | p90 ms | p99 ms | max ms |
| --- | --: | --: | --: | --: | --: |
| list-panes (client) | 61 | 0.5 | 4.0 | 52.2 | 52.2 |
| capture-pane | 11 | 3.7 | 9.4 | 45.6 | 45.6 |
| all | 72 | 0.5 | 4.6 | 52.2 | 52.2 |

Duty cycle 0.41%. Processes launched: 11 a minute, from 73.

Eight busy and four idle panes (load 15.1 to 9.2):

| command | calls/min | p50 ms | p90 ms | p99 ms | max ms |
| --- | --: | --: | --: | --: | --: |
| capture-pane | 490 | 2.9 | 3.4 | 5.1 | 9.3 |
| list-panes (client) | 61 | 0.7 | 1.0 | 1.6 | 1.6 |
| all | 551 | 2.8 | 3.3 | 5.0 | 9.3 |

Duty cycle 2.53%. Processes launched: 490 a minute, from 552.

The runs before and after met different load, so compare the launch counts, not the tails.

## Budgets and tests

The idle census (`idle_board_spawn_budget`), with the client on, counted 4 tmux launches in a minute against 64 in the ov-1429 reports, and no `list-panes` process. It now bounds them at 20 and 1.

The ov-1429 read and pane-echo tests do not turn the client on. On this host at load 6 to 15:

- `pane_echo_stays_under_100ms_during_cleanup`: passed five of six runs, with longest echoes of 4.8 to 5.9 ms. The first run held a key for 390 ms.
- `board_read_latency_with_engine_work`: passed five of eight runs. The misses were Plan at 3.6 s and 2.4 s against 2 s, and Workflow Get at 1.14 s against 1 s. The run with Plan at 2.4 s also took 582 s for Workflow Get. Another worktree was building the whole workspace during the later runs. The stall did not recur in the runs that followed, and its cause is unknown. These runs were not compared with the base commit.

With the client forced on for every `TmuxServer`, 4,794 of 4,801 `farcooler-tmux` and `farcooler-daemon` tests passed. One of the seven, `no_server_is_asked_about_once`, counts spawns and saw the one extra attach. It and two others passed on the unforced code. The last four still failed there: two seat tests that fail under an agent session, `apply_strips_inherited_git_variables_and_sets_the_pins`, and `a_build_step_runs_nextest_with_its_build_jobs`. All 687 `farcooler-cli` tests passed against the built daemon.

The client was run only with tmux 3.6 on Linux.

## What this does not settle

- The November 23 sample (tmux alive in 23 of 40) is not explained by these times. At the rates and durations above, a sample would rarely catch a client. That sample was on the owner's Mac under load, where a spawn may cost far more.
- Under busy panes the launches are screen reads, one per moved pane per second. They are outside the idle inventory and unchanged.
