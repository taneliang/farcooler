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
engines` and `walk-ticket.mjs runner` weren't run. There is no `rustfmt` here; CI doesn't check formatting.

## Test proof

