# ov-1907: two doors

You add a runner once. A runner lets in a browser. Connect only opens a session. This is option 1 of
[ov-1901](../ov-1901/README.md).

## What changed

- **Web.** Add a Runner is now two screens. **Open Your Runners in This Browser** lists the account's runners this
  browser can't open, and each leads to **Let This Browser Into <runner>**. **Add a New Runner** is for a computer
  that isn't listed. Set Up opens that runner's screen, and a runner that doesn't recognize the browser offers Let
  This Browser In. Screens are in [screens/](screens/), at 1280 px light and 320 px dark.
- **Relay.** `/connect` says when the runner is already in the signed-in account. A paired runner learns its account
  with its own token (`/v1/runner/account`). A renamed runner keeps its name. `join` sends "A runner was connected to
  your account" for a new runner.
- **CLI.** `runner connect` on a listed runner stops before it makes a code; `--again` overrides.

## Choices

- **Mismatch: `join` lets the browser in only after They Match.** The other choice, removing the browser from the
  mismatch screen, means dialing the wrong runner from the browser, which can fail and leave the key there.
- **The runner asks for the approval every second** (it was every 3), because its key is written only then, and the
  page's Connect comes right after.
- **A rename is remembered from the audit log** (`runner.renamed`), with no migration.
- **Show QR Code opens the existing Approve From Another Device screen**, with Back to the runner's screen.
- **Approve From Another Device on Add a New Runner** shows only when the account has no runners.
- **A stopped `runner connect` exits 0**: nothing is wrong.

## The wrong paths

| Path | Walked in |
| --- | --- |
| `runner connect` on a listed runner stops with no code | `join-walk.mjs`, `connect-walk.mjs` |
| Its code typed at `/connect` anyway | `join-walk.mjs` |
| Add a New Runner for a listed runner adds nothing twice | `join-walk.mjs` |
| The command run on another computer than the one chosen writes no key | `join-walk.mjs` |

The walk rig's WebRTC stub added a runner to the directory before it had joined. The join stub's directory is now
taken as complete.

## Checks

Run on carson: `walk-join.mjs` and `walk-device.mjs` at every stage, `walk-chat.mjs page`, `walk-needs-you.mjs`,
`walk-reconnect.mjs daemon`, `walk-ticket.mjs page`, `layout-check.mjs page`, `connect-walk.mjs`, the relay, web and
site unit tests, `cargo test` for the CLI, client, ceremony and `crates/web`, and the repo's lints. Under load 27,
`walk-ticket.mjs page` failed its `ticket-key` and `board-glacier` parts; both passed run alone. `walk-reconnect.mjs
engines` and `walk-ticket.mjs runner` weren't run. After the proof below, `walk-join.mjs runner` and `walk-device.mjs runner` were run again with the real CLI and passed. There is no `rustfmt` here; CI doesn't check formatting.

## Test proof

The first proof (run 50185858667, head `eda5320bb`) did not hold: 7 mutants survived, two on `--again` and `--claim`
in `runner connect` and five in `join`'s poll loop, which no test reached. Both decisions are now plain functions
(`asks_first`, `register_step`) with tests, and the second proof holds. The filter is `runner_connect join::
enroll_view account_view`, which covers the tests this ticket changed in those packages. The web and relay changes
are proved by the walks and unit tests above, not by this.

Base `51f3083fb`, head `45c2d1de4`. `cargo test` arguments: `-- runner_connect join:: enroll_view account_view`. 2 mutant shards. Run: https://github.com/taneliang/farcooler/actions/runs/50199489138

### Mutants in the changed lines

Head only, every mutant of the lines `git diff base head` touches in each file, and each must be caught; a timeout counts as caught. cargo-mutants: `--in-diff --in-place --sharding=round-robin --shard k/n`, nextest `--fail-fast`.

| File | Caught | Timed out | Missed | Unviable | Holds |
|---|---|---|---|---|---|
| `crates/cli/src/runner_connect.rs` | 16 | 0 | 0 | 2 | yes |
| `crates/cli/src/join.rs` | 11 | 0 | 0 | 2 | yes |
| `crates/client/src/enroll_view.rs` | 4 | 0 | 0 | 0 | yes |
| `crates/client/src/account_view.rs` | 1 | 0 | 0 | 0 | yes |

### Coverage

`cargo llvm-cov` over the same packages and arguments. Changed lines: of the lines the diff changes in a named file, those llvm-cov measures, covered on base (the lines it removes) and on head (the lines it adds); head's share must not be lower. Base's tests run 3 times and head's once; base's counts here are its first run's. Lost: a line all 3 base runs cover, unchanged on head and not covered there. A line only some base runs cover is unstable: listed below, and it doesn't fail the verdict.

| File | Changed lines covered, base | Changed lines covered, head | Base covered | Head covered | Unchanged lines lost |
|---|---|---|---|---|---|
| `crates/cli/src/join.rs` | 2/13 | 39/52 | 19 | 57 | 0 |
| `crates/cli/src/runner_connect.rs` | 1/2 | 30/35 | 97 | 126 | 0 |
| `crates/client/src/account_view.rs` | 1/1 | 1/1 | 297 | 297 | 0 |
| `crates/client/src/enroll_view.rs` | 3/7 | 26/44 | 164 | 187 | 0 |

187 other files have the same covered-line count and lose no line.

### Verdict

**Holds**: every mutant in the changed lines is caught, changed-line coverage is not lower, no covered line is lost.
