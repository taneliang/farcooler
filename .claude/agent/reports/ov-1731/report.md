# ov-1731: The hold and adopted tmux servers

## Verdict

The failure was real. ov-1712 (f4e7819d5, Dec 7), which landed after the Dec 6
finding, already fixes it for as long as the agent runs. One gap was left: once
the agent has exited and the hold is waiting on processes that left its group,
it stopped reaping. This ticket closes that gap.

## Reproduce

On carson, inside an engine step, from the repo root:

```sh
export CARGO_TARGET_DIR="$FARCOOLER_SCRATCH/target"
cargo test -p farcooler-client --lib --no-run   # prints the test binary's path
B=<that path>
R=$HOME/.local/share/farcooler-runner-canary/releases
$R/6710-9XrAmX/farcoolerd-canary --native-hold "$FARCOOLER_SCRATCH/n.sock" -- \
  /bin/sh -c "cd $PWD/crates/client && CARGO_MANIFEST_DIR=$PWD/crates/client \
  $B starts_its_own_rep starts_only_its_own_rep > $FARCOOLER_SCRATCH/old.log 2>&1" </dev/null
```

A nested hold is the subreaper for what runs under it, so the release chosen
here decides the result. Any release without ov-1712 will do.

| Hold the two tests ran under | Result |
|---|---|
| 6710-9XrAmX (4943a7d, no ov-1712) | both fail: `tmux server … survived SIGKILL` |
| 6752-JoJjmT (770b446, has ov-1712) | both pass |
| this branch's `farcoolerd` | both pass |
| none nested: this step's own hold (6752) | both pass |

The two tests are `a_phone_starts_its_own_rep` and
`a_members_phone_starts_only_its_own_rep`.

A step passes them only when its hold comes from a release with ov-1712. A hold
keeps the binary it started with.

## The gap left after ov-1712

Seen on carson on Dec 8: the holds with pids 2238760 (6725) and 3127672 (6735),
both with ov-1712, held 568 and 701 zombies, 112 and 160 of them tmux servers.
In both the `claude` leader had exited and the hold was waiting on strays. That
loop never called `reap_orphans`, and `reap_orphans` stopped at the first exited
child it was shown, which by then was the unreaped leader.

This does not fail a step's own tests, since the agent has exited. It does leave
anything that is still running unable to see a process it killed go.

Those holds keep their zombies until they exit. This change reaches only holds
started from a release that includes it.

## Tests

In `crates/daemon/src/native_hold_tests.rs`. They launch the built `farcoolerd`,
so rebuild it (`cargo build -p farcooler-daemon --bin farcoolerd`) before trying
a change against them.

| Test | Without the ov-1731 change | With no reaping while the agent runs |
|---|---|---|
| `a_hold_reaps_a_reparented_tmux_server` | passes (ov-1712 covers it) | fails: `survived SIGKILL` |
| `a_hold_reaps_the_orphans_it_adopts_after_its_agent_exits` | fails: still a zombie | fails |

With the change, all 25 `native_hold` tests pass. Clippy on `farcooler-daemon`
(lib and tests), the file size budget and the doc comment check are clean.
