# ov-1700: The second landing gate failed on host load, not on this change

## What failed

The gate named `cargo test --workspace --doc`. That step passes in this tree:
17 doc-test results, all ok, exit 0. The log the gate pointed to,
`web-40591188.log`, comes from the csp-check walk on the fake daemon. Every
walk in that log passed except the echo budget:

```
echo while 4 x seq 1 2000000 ran in another pane ... n=37 p50=11.1 ms p95=109.1 ms max=158.9 ms
keystroke echo under load was 109.1 ms at p95, over 100 ms
```

## Why it is not this branch

The branch changes nothing on the keystroke path. Its changes under
`services/web/`, `crates/web/` and `crates/client/` are `chat-rows.ts`,
`engine_view.rs` and client tests, and only these changes made the gate run the walks.

Here is the same walk on this tree (372d33013), on this Linux host with 12 cores:

| load average | p50 | p95 | result |
|---|---|---|---|
| ~27 | 33.8 ms | 159.3 ms | over |
| ~27 | 47.2 ms | 102.8 ms | over |
| ~27 | 44.5 ms | 132.9 ms | over |
| 2.3 | 3.1 ms | 24.4 ms | pass, no CSP violations |

The p95 follows the host's load. It does not follow the code. On a quiet host
the walk sits about 75 ms under the bound.

Command, from `services/web` after a canary dist and `fake_daemon` build:

```sh
node test/browser/csp-check.mjs --fake-daemon "$CARGO_TARGET_DIR/debug/examples/fake_daemon" --tunnel-delay 100
```

## This ticket's tests

- `farcooler-daemon::a_runner_moves_to_a_new_machine`: passes.
- `farcooler-store runner_move`: 8 of 8 pass.
- `farcooler-daemon --lib runner_move`: 2 of 2 pass.
