# ov-1561: device removal proven across accounts

## Account B can't remove account A's things

`services/relay/test/account-web.test.ts`, "another account removing yours".
Bob signs each request with a verified passkey of his own, and gets
`404 {error: "not found"}` for each of Alice's things:

- a device
- an app install
- a runner
- an older pairing

Each one stays. For a runner or pairing, Bob is turned away before any passkey
is asked, so no `account.change` audit line names him.

Each test was seen failing first with its account scope taken out of the query
(swapped for `? IS NOT NULL`, so the bindings stay the same), one at a time:

| Scope removed | Test that went red |
| --- | --- |
| `revokeDevice`'s `SELECT … AND account_id = ?` (directory/devices.ts) | the device test (200, not 404) |
| `deleteOwned`'s `DELETE … AND account_id = ?` (account.ts) | the install test, and the older "never removes another account's install" |
| `removeRunnerRoute`'s `memberships … m.account_id = ?` (account-web.ts) | the runner test: Bob's passkey was asked and audited. `removeRunnerAs` still refused with 404, so the audit line is what catches this |
| the pairing check's `d.account_id = ?` (account-web.ts) | the pairing test: same as the runner |

`revokeDevice`'s `UPDATE … AND account_id = ?2` is a second guard behind its
`SELECT`. Removing it alone fails nothing, because the `SELECT`'s 404 still
holds.

## Removing this browser, or the last device

Removing is allowed, and there is a working way back in. Since ov-1601, being
signed in is all a device needs to belong to the account. Refusing the removal
would leave a lost or stolen last device impossible to cut off.

"removing this browser, the account's last device" tests this:

1. Alice's only device removes itself.
2. Her session still loads the overview.
3. The removed passkey is refused (`unconfirmed`), and registering it again is
   refused (`revoked`).
4. A new passkey made under the same sign-in is trusted at once, and it can
   make a change.

The sheet says this before the touch (crates/client `account_view`, tested by
`removing_this_browser_or_the_last_device_says_the_way_back_in`):

- This browser's row: "To use it again, sign out and back in here to make a
  new passkey, then add it to your runners as you would a new browser."
  It used to say "add it from another device", which is no longer how it works.
- The only device on the account: the row also says "It's your account's only
  device".
- A later change with the removed passkey: "Sign out and back in to make a new
  one."

## Captures

`services/web/test/browser/account-capture.mjs` draws the real sheet code and
stylesheet over 12 devices. This browser has a 120-character name (the most
the relay lists), and another device has a long name with no spaces. There are
also 2 installs and 3 runners. The script shoots 320, 768 and 1280 px wide, in
light and dark, plus this browser's Remove confirmation at 320 px. It fails if
the page or the sheet scrolls sideways, or anything sits outside the sheet.
Every shot passed.

The overflow check has been seen to fail. The first run drew without the
stylesheet: index.html's link now carries `integrity`, so the `.replace` that
needs-capture.mjs and plan-capture.mjs still use matched nothing. That run
flagged the long name overflowing at 320 px. This script now matches the link
by pattern and stops if it is left in. The two older scripts have the same
silent miss and were not changed here.

The shots here are cut to 1x and 128 colors to keep the repository small.

    cargo build -p farcooler-client --example account_view_bin
    ACCOUNT_VIEW_BIN=<target>/debug/examples/account_view_bin node test/browser/account-capture.mjs OUT
