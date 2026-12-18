# ov-1911: iOS shows "no passkeys saved" before 1Password

## What is proven, and what is not

Proven from Carson's own files (public keys only): the fence's `~/.ssh/authorized_keys` holds **four distinct
passkeys** for this account, on five lines (the `vZHVVqjM` key has two client lines):

| fingerprint | name |
|---|---|
| `SHA256:lPwZhm4N…` | farcooler-Chrome-on-Mac-lPwZhm4N |
| `SHA256:vZHVVqjM…` | farcooler-Chrome-on-Mac-vZHVVqjM |
| `SHA256:s6rn2NC6…` | farcooler-Chrome-on-Mac-s6rn2NC6 |
| `SHA256:dEpQK5Gn…` | farcooler-Chrome-on-Mac-dEpQK5Gn |

So the runner admits more than one passkey, matching the three in 1Password plus others. The RP ID is right
(`passkey.rs`, `Channel::app_host`). `assertWith` (device.ts) sent `allowCredentials` with the one id this browser
remembered, and nothing else.

**Not proven here:** which credential id the page asked for and which one 1Password returned. That is in the
Details record of ov-1903, which only the owner's iPhone has; this run cannot read it. The cause is therefore the
lead in the ticket, stated as the best fit: iOS filters the sheet by `allowCredentials` against the ids the manager
registered with iOS. The remembered id is not among them, so iOS says "no passkeys saved". Picking 1Password by hand
skips that filter.

## The change

- `src/client/other-passkeys.ts` (new): the prompt now names every passkey the account's runners admit that the page
  can name, with this browser's own first. They come from the account's pin statements (credential id and public
  key), and only where that public key is on the account's device list and not revoked, which is what the fence is
  written from. Who may log in is unchanged, and `crates/fence` is untouched.
- If another of those passkeys answers, the SSH key was already offered as the old one, so that sign-in ends with
  `passkey_switched` ("Connect again"). This browser adopts the passkey that answered and keeps the old one named.
  The next Connect is one touch with the same security, and the first sheet then shows a passkey iOS has.
- `joinRunner` read the passkey once per page; it now reads it at each sign-in, so Reconnect uses the adopted one.
- Settings: Account already lists each passkey device with kind and "Seen N ago" and a Remove button
  (`account_view.rs` `device`, relay `last_seen_at`). That list is per account, not per runner; the per-runner
  list stays in the Devices sheet. I did not add a per-runner "last used", since runners record no sign-in time.

## Test

`services/web/test/other-passkeys.test.ts`: two tests that fail without the change and pass with it (the prompt names
the admitted passkeys and not a revoked one; an answer from another passkey ends the sign-in and is adopted). The
web suite passes (63 files, 739 tests).

## Which 1Password entry to keep

Keep the one that answers last in the steps below (the one Settings marks "This browser" once adopted). Remove the
other Far Cooler entries only after Settings no longer lists their devices; remove the stale devices first via
Account, then delete the entries in 1Password.

## What the owner taps

1. Open the canary page on the iPhone and tap Connect. The first sheet should now list a Far Cooler passkey.
2. If the page says "Your device answered with another of your Far Cooler passkeys", tap Connect once more. That is
   the one-time switch.
3. Open Account (Settings) and note which device is "This browser". Remove the stale devices there, then delete the
   matching 1Password entries.
4. If the sheet still says "no passkeys saved", send the Details text: it names the ids.
